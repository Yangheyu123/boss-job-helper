"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {
  createChatEnv,
  installGlobals,
} = require("./mock_env.js");

const env = createChatEnv({ pathname: "/web/user/chat" });
installGlobals(env);

globalThis.__BOSS_HELPER_TEST__ = true;
globalThis.__BOSS_HELPER_SKIP_AUTO_INIT__ = true;

const helper = require("../Boss_helper.js");
const {
  CONFIG,
  DEDUP_MODES,
  normalizeDedupMode,
  state,
  parseKeywords,
  matchKeywords,
  SalaryFontDecoder,
  parseSalaryDetail,
  evaluateSalary,
  DOMCache,
  StorageManager,
  DeliveredRecordManager,
  StatePersistence,
  ChatSessionManager,
  ChatIntentAnalyzer,
  HRInteractionManager,
  Core,
  UI,
  toggleChatProcess,
} = helper;

CONFIG.CHAT.NEW_ONLY_SCAN_INTERVAL_MS = 40;
CONFIG.CHAT.POLL_ROUND_PAUSE_MS = 60;
CONFIG.CHAT.POLL_COOLDOWN_MS = 60;

const G1 = "您好，我看到贵司这个岗位非常匹配我的技术方向";
const G2 = "我有三年前端开发经验，期待与您进一步沟通谢谢";
const GREETINGS = [
  { id: "g1", content: G1 },
  { id: "g2", content: G2 },
];

const CHAT_SESSIONS_KEY = CONFIG.STORAGE_KEYS.CHAT_SESSIONS;
const PENDING_KEY = CONFIG.STORAGE_KEYS.PENDING_JOB_CONTEXT;

function resetWorld(opts = {}) {
  const {
    chats = [],
    activeUid = null,
    greetings = GREETINGS,
    settings = {},
    pathname = "/web/user/chat",
  } = opts;

  env.storage.clear();
  ChatSessionManager.clearAll();
  ChatSessionManager.reload();

  state.isRunning = false;
  Core.runToken++;
  Core.clearMessageObserver();
  Core.resetChatEngineState();
  Core._seenListPreviews = new Map();
  Core.lastProcessedMessage = null;
  Core.currentMonitoredHR = null;
  Core.clearDomCache();
  DOMCache.clear();

  Object.assign(state.chatStats, {
    introSentCount: 0,
    resumeSentCount: 0,
    rejectedSkippedCount: 0,
    pollRound: 0,
    currentAction: "待命",
  });

  state.includeKeywords = [];
  state.excludeKeywords = [];
  state.locationKeywords = [];
  state.salaryMin = 0;
  state.salaryMax = 0;
  state.salaryHardMax = 0;
  state.salaryExcludeFloorAtMax = true;
  state.salaryAllowUnparsed = true;
  state.includeKeywordMatchMode = "any";
  state.locationKeywordMatchMode = "any";
  state.deliveredRecords = [];

  for (const key of [
    "processedHRs",
    "sentGreetingsHRs",
    "sentResumeHRs",
    "sentImageResumeHRs",
  ]) {
    state.hrInteractions[key].clear();
  }

  Object.assign(state.settings, {
    autoSendIntro: true,
    onlyFollowUpUserInitiated: true,
    autoSendResumeOnRequest: true,
    autoSkipRejected: true,
    autoAgreeExchangeContact: false,
    useAutoSendResume: false,
    useAutoSendImageResume: false,
    imageResumes: [],
    autoReply: false,
    randomDelayEnabled: false,
    communicationMode: "new-only",
    communicationIncludeKeywords: "",
    communicationKeywordMatchMode: "any",
    actionDelays: { click: 130 },
    greetingsList: greetings.map((g) => ({ ...g })),
  }, settings);

  env.location.pathname = pathname;
  env.location.href = "https://www.zhipin.com" + pathname;

  env.chats.clear();
  for (const c of chats) {
    env.chats.set(c.uid, JSON.parse(JSON.stringify(c)));
  }
  env.sentTexts = [];
  env.clickLog = [];
  env.resumeSends = 0;
  env.cardClicks = [];
  env.afterSend = null;
  env.resumes = [{ name: "张三_前端_简历.pdf" }];
  env.buildChatPage(activeUid);
  env._logPanel = env.document.getElementById("pro-log");
}

function startRun() {
  state.isRunning = true;
  return ++Core.runToken;
}

function stopRun() {
  state.isRunning = false;
  Core.runToken++;
  Core.clearMessageObserver();
}

function baseInfo(uid, hrName, company, jobTitle) {
  return { uid, hrName, company, jobTitle };
}

function storedSessions() {
  const raw = env.storage.getItem(CHAT_SESSIONS_KEY);
  return raw ? JSON.parse(raw) : {};
}

function findStoredByKey(key) {
  return storedSessions()[key] || null;
}

function findStoredByUid(uid) {
  const s = ChatSessionManager.findSession({ uid });
  return s ? findStoredByKey(s.key) : null;
}

// ============================================================
// 【A】关键词解析与匹配
// ============================================================

test("【A】parseKeywords：中英文/多分隔符/数组输入", () => {
  assert.deepEqual(parseKeywords("前端,后端；测试\n全栈"), [
    "前端",
    "后端",
    "测试",
    "全栈",
  ]);
  assert.deepEqual(parseKeywords(["Java", " Go ", ""]), ["java", "go"]);
  assert.deepEqual(parseKeywords("JAVA Script"), ["java script"]);
  assert.deepEqual(parseKeywords("，，；"), []);
  assert.deepEqual(parseKeywords(""), []);
  assert.deepEqual(parseKeywords(null), []);
});

test("【A】matchKeywords：ANY/ALL 模式、大小写与空关键词放行", () => {
  assert.equal(matchKeywords("高级前端工程师", ["前端", "Java"]), true);
  assert.equal(matchKeywords("Java开发", ["前端", "java"], "any"), true);
  assert.equal(
    matchKeywords("Java开发", ["java", "python"], "all"),
    false
  );
  assert.equal(matchKeywords("Java开发", ["java", "开发"], "all"), true);
  assert.equal(matchKeywords("React 开发", ["react"]), true);
  assert.equal(matchKeywords("任意文本", []), true);
  assert.equal(matchKeywords("任意文本", ["", "  "]), true);
  assert.equal(matchKeywords("", ["前端"]), false);
});

// ============================================================
// 【B】薪资解析与区间过滤
// ============================================================

test("【B】parseSalaryDetail：各格式换算为 K/月", () => {
  assert.deepEqual(parseSalaryDetail("8-12K").range, { min: 8, max: 12 });
  assert.deepEqual(parseSalaryDetail("6-8千").range, { min: 6, max: 8 });
  assert.deepEqual(parseSalaryDetail("1.2-2万").range, { min: 12, max: 20 });
  assert.deepEqual(parseSalaryDetail("6000-8000元/月").range, {
    min: 6,
    max: 8,
  });
  const year = parseSalaryDetail("12-20万/年");
  assert.equal(year.reason, "ok");
  assert.equal(year.range.min, 10);
  assert.equal(year.range.max, 16.67);
  assert.deepEqual(parseSalaryDetail("10K·14薪").range, { min: 10, max: 10 });
  assert.deepEqual(parseSalaryDetail("10k").range, { min: 10, max: 10 });
  assert.deepEqual(parseSalaryDetail("15万/年").range.min, 12.5);
});

test("【B】parseSalaryDetail：面议/日薪/时薪/周薪/字体反爬/空值", () => {
  assert.equal(parseSalaryDetail("面议").reason, "negotiable");
  assert.equal(parseSalaryDetail("200元/天").reason, "daily");
  assert.equal(parseSalaryDetail("300元/日").reason, "daily");
  assert.equal(parseSalaryDetail("50元/小时").reason, "hourly");
  assert.equal(parseSalaryDetail("80元/周").reason, "weekly");
  assert.equal(
    parseSalaryDetail("8\uE00A-12K").reason,
    "font_obfuscated"
  );
  assert.equal(parseSalaryDetail("").reason, "empty");
  assert.equal(parseSalaryDetail("随便写点文字").reason, "unrecognized");
});

test("【B】evaluateSalary：区间过滤与「排除底薪≥上限」", () => {
  state.salaryMin = 8;
  state.salaryMax = 12;
  state.salaryExcludeFloorAtMax = true;
  state.salaryAllowUnparsed = true;
  try {
    assert.equal(evaluateSalary("6-8K").pass, true);
    assert.equal(evaluateSalary("6-8K").reason, "matched");
    assert.equal(evaluateSalary("10-15K").pass, true);
    assert.equal(evaluateSalary("8-12K").pass, true);
    assert.equal(evaluateSalary("12-12K").pass, true, "固定薪资=上限不误杀");
    assert.equal(evaluateSalary("12-18K").pass, false);
    assert.equal(evaluateSalary("12-18K").reason, "above_max");
    assert.equal(evaluateSalary("5-7K").pass, false);
    assert.equal(evaluateSalary("5-7K").reason, "below_min");
    assert.equal(evaluateSalary("1-2万").pass, true);
    const annual = evaluateSalary("15-25万/年");
    assert.equal(annual.pass, false, "约12.5-20.8K，底薪已高于12K上限");
    assert.equal(annual.reason, "above_max");

    const unparsed = evaluateSalary("面议");
    assert.equal(unparsed.parsed, false);
    assert.equal(unparsed.pass, true);

    state.salaryAllowUnparsed = false;
    assert.equal(evaluateSalary("面议").pass, false);

    state.salaryExcludeFloorAtMax = false;
    assert.equal(evaluateSalary("12-18K").pass, true);
  } finally {
    state.salaryMin = 0;
    state.salaryMax = 0;
    state.salaryExcludeFloorAtMax = true;
    state.salaryAllowUnparsed = true;
  }
});

test("【B】evaluateSalary：未设区间时不限", () => {
  assert.deepEqual(evaluateSalary("99-999K"), {
    pass: true,
    parsed: true,
    reason: "no_limit",
    range: null,
  });
});

// ============================================================
// 【C】拒绝检测最高优先级 & 防误杀
// ============================================================

test("【C】analyzeRejection：明确拒绝话术必须全部命中", () => {
  const mustReject = [
    "不好意思，不太合适",
    "很遗憾，不合适",
    "这个岗位您不太合适",
    "暂时不考虑了",
    "抱歉，我们暂时不考虑",
    "岗位已招满",
    "感谢投递，但目前经验不太匹配，祝早日找到心仪工作",
    "感谢您的简历，目前不太合适",
  ];
  for (const msg of mustReject) {
    const r = ChatIntentAnalyzer.analyzeRejection({ friendMessages: [msg] });
    assert.equal(r.rejected, true, `应判拒绝: ${msg}`);
    assert.equal(r.source, "friend");
    assert.ok(r.reason.length > 0, `应有拒绝原因: ${msg}`);
  }
});

test("【C】analyzeRejection：系统提示（标记不合适/职位关闭）最高优先级", () => {
  for (const sys of [
    "对方已将该沟通标记为不合适",
    "该职位已关闭",
    "职位已下线",
    "对方已将您屏蔽，无法继续沟通",
  ]) {
    const r = ChatIntentAnalyzer.analyzeRejection({ systemMessages: [sys] });
    assert.equal(r.rejected, true, `系统提示应判拒绝: ${sys}`);
    assert.equal(r.source, "system");
  }
});

test("【C】analyzeRejection：正向/试探话术绝不能误判为拒绝", () => {
  const mustPass = [
    "非常合适，发份简历看看合不合适",
    "不好意思刚在开会，能发份简历吗",
    "请问您考虑过来聊聊吗？",
    "简历看过了，明天电话聊，工作顺利",
    "你说你不匹配，其实我看你挺合适的",
    "这个岗位您觉得合适吗？",
  ];
  for (const msg of mustPass) {
    const r = ChatIntentAnalyzer.analyzeRejection({ friendMessages: [msg] });
    assert.equal(r.rejected, false, `不应误判拒绝: ${msg}`);
  }
});

test("【C】P0回归：既含简历又含拒绝的消息 -> 拒绝优先且绝不触发发简历", () => {
  const msg = "感谢您的简历，目前不太合适";
  const reject = ChatIntentAnalyzer.analyzeRejection({
    friendMessages: [msg],
  });
  assert.equal(reject.rejected, true);

  const resumeReq = ChatIntentAnalyzer.analyzeResumeRequest({
    friendMessages: [msg],
  });
  assert.equal(resumeReq.requested, false);
  assert.equal(resumeReq.blockedByRejection, true);

  const resumeReqWithCard = ChatIntentAnalyzer.analyzeResumeRequest({
    friendMessages: [msg],
    cards: [
      {
        text: "请求发送简历",
        cardType: "resume",
        direction: "friend",
        isRecent: true,
        hasAgreeBtn: true,
      },
    ],
  });
  assert.equal(resumeReqWithCard.requested, false, "拒绝时连求简历卡片也不点");
  assert.equal(resumeReqWithCard.blockedByRejection, true);
});

// ============================================================
// 【D】发起方判定
// ============================================================

test("【D】isUserInitiatedConversation：我方首条/HR主动/空会话", () => {
  const myself = ChatIntentAnalyzer.isUserInitiatedConversation({
    firstSpeaker: "myself",
    myselfMessages: ["你好"],
    friendMessages: [],
  });
  assert.equal(myself.userInitiated, true);
  assert.equal(myself.initiator, "user");

  const friend = ChatIntentAnalyzer.isUserInitiatedConversation({
    firstSpeaker: "friend",
    myselfMessages: [],
    friendMessages: ["你好"],
  });
  assert.equal(friend.userInitiated, false);
  assert.equal(friend.initiator, "hr");

  const friendOnly = ChatIntentAnalyzer.isUserInitiatedConversation({
    firstSpeaker: "none",
    myselfMessages: [],
    friendMessages: ["你好", "在吗"],
  });
  assert.equal(friendOnly.userInitiated, false);
  assert.equal(friendOnly.initiator, "hr");

  const empty = ChatIntentAnalyzer.isUserInitiatedConversation({
    firstSpeaker: "none",
    myselfMessages: [],
    friendMessages: [],
  });
  assert.equal(empty.userInitiated, false);
  assert.equal(empty.initiator, "unknown");
});

// ============================================================
// 【E】模板历史对账 detectAlreadySentIntro
// ============================================================

test("【E】detectAlreadySentIntro：未配置文案/部分发送/全部发送", () => {
  const none = ChatIntentAnalyzer.detectAlreadySentIntro(["你好"], [], []);
  assert.equal(none.alreadySent, true);
  assert.equal(none.totalConfigured, 0);

  const partial = ChatIntentAnalyzer.detectAlreadySentIntro(
    [G1],
    GREETINGS,
    []
  );
  assert.equal(partial.alreadySent, false, "仅发出第1段且我方消息<2，不能判定发完");
  assert.deepEqual(partial.matchedIndices, [0]);

  const full = ChatIntentAnalyzer.detectAlreadySentIntro(
    ["你好", G1, G2],
    GREETINGS,
    []
  );
  assert.equal(full.alreadySent, true);
  assert.equal(full.matchedCount, 2);

  const noneMatch = ChatIntentAnalyzer.detectAlreadySentIntro(
    ["你好"],
    GREETINGS,
    []
  );
  assert.equal(noneMatch.alreadySent, false);
  assert.equal(noneMatch.matchedCount, 0);
});

test("【E】detectAlreadySentIntro：HR秒回多条也不会误标已发模板", () => {
  const r = ChatIntentAnalyzer.detectAlreadySentIntro(
    ["你好"],
    GREETINGS,
    ["你好", "在吗", "发份简历吗"]
  );
  assert.equal(r.alreadySent, false);
  assert.equal(r.matchedCount, 0);
});

test("【E】detectAlreadySentIntro：成熟多轮对话保护（我方>=3条且对方>=2条）", () => {
  const r = ChatIntentAnalyzer.detectAlreadySentIntro(
    ["你好", "在的", "我看还行，先聊聊"],
    GREETINGS,
    ["你好", "方便聊聊吗", "我们这边急招"]
  );
  assert.equal(r.alreadySent, true);
  assert.ok(r.reason.includes("成熟多轮对话"));
});

// ============================================================
// 【F】ChatSessionManager：主键迁移 / 公司名归一化 / 持久化
// ============================================================

test("【F】主键迁移：hr:张三|甲公司 补全 uid/jobTitle 后升级且删除旧键", () => {
  resetWorld();
  const s1 = ChatSessionManager.getOrCreate({
    hrName: "张三",
    company: "甲公司",
  });
  assert.equal(s1.key, "hr:张三|甲公司");
  ChatSessionManager.markIntroSent(s1.key, 2);
  ChatSessionManager.markResumeSent(s1.key);

  const s2 = ChatSessionManager.getOrCreate({
    uid: "u_888",
    hrName: "张三",
    company: "甲公司",
    jobTitle: "前端工程师",
  });
  assert.equal(s2.key, "uid:u_888");
  assert.equal(s2.introSent, true);
  assert.equal(s2.resumeSent, true);
  assert.equal(s2.jobTitle, "前端工程师");

  const mapRaw = storedSessions();
  assert.equal(
    Object.keys(mapRaw).length,
    1,
    "旧键必须被删除，绝不产生分裂重复记录"
  );
  assert.ok(mapRaw["uid:u_888"], "新键 uid:u_888 必须存在");
  assert.ok(
    mapRaw["uid:u_888"].aliases.includes("hr:张三|甲公司"),
    "旧键应保留在 aliases 中"
  );

  const refound = ChatSessionManager.findSession({
    hrName: "张三",
    company: "甲公司",
  });
  assert.ok(refound);
  assert.equal(refound.key, "uid:u_888");
});

test("【F】同 HR 不同岗位不误并：jobTitle 不同则不复用记录", () => {
  resetWorld();
  const a = ChatSessionManager.getOrCreate({
    uid: "u1",
    hrName: "张三",
    company: "甲公司",
    jobTitle: "前端工程师",
  });
  const b = ChatSessionManager.getOrCreate({
    uid: "u2",
    hrName: "张三",
    company: "甲公司",
    jobTitle: "后端工程师",
  });
  assert.notEqual(a.key, b.key, "不同岗位必须使用不同主键");
  assert.equal(b.introSent, false, "新岗位会话不得继承已发标记");
  assert.equal(storedSessions()["uid:u1"] !== undefined, true);
  assert.equal(storedSessions()["uid:u2"] !== undefined, true);
  assert.equal(Object.keys(storedSessions()).length, 2);
});

test("【F】markIntroSent 后同 HR 不同岗位不误继承旧版 Set 的 introSent 标记", () => {
  resetWorld();
  const a = ChatSessionManager.getOrCreate({
    uid: "u1",
    hrName: "张三",
    company: "甲公司",
    jobTitle: "前端工程师",
  });
  ChatSessionManager.markIntroSent(a.key, 1);
  const b = ChatSessionManager.getOrCreate({
    uid: "u2",
    hrName: "张三",
    company: "甲公司",
    jobTitle: "后端工程师",
  });
  assert.equal(
    b.introSent,
    false,
    "同 HR 的第二个不同岗位不得误继承第一个岗位的 introSent 标记"
  );
  assert.equal(ChatSessionManager.findSession({ uid: "u1" }).introSent, true);
});

test("【F】公司名归一化：甲公司·杭州 与 甲公司 同键（列表/头部层拆分 + _norm 兜底）", () => {
  resetWorld();
  assert.equal(ChatSessionManager._norm(" 甲公司 "), "甲公司");
  assert.equal(ChatSessionManager._norm("甲公司·杭州"), "甲公司杭州");

  const s = ChatSessionManager.getOrCreate({
    uid: "u900",
    hrName: "李四",
    company: "甲公司",
    jobTitle: "测试工程师",
  });

  const chats = [
    {
      uid: "u900",
      hrName: "李四",
      company: "甲公司·杭州",
      headerCompany: "甲公司",
      jobTitle: "测试工程师",
      messages: [{ side: "myself", text: "你好" }],
    },
  ];
  for (const c of chats) env.chats.set(c.uid, JSON.parse(JSON.stringify(c)));
  env.buildChatPage("u900");

  const items = Core.getChatListItems();
  assert.equal(items.length, 1);
  assert.equal(
    items[0].company,
    "甲公司",
    "列表项公司名「甲公司·杭州」应归一化为「甲公司」"
  );

  const found = ChatSessionManager.findSession(items[0]);
  assert.ok(found, "带 ·杭州 后缀的列表项应能命中已存在会话");
  assert.equal(found.key, s.key);
});

test("【F】markIntroProgress/markIntroSent/markResumeSent 落盘与统计", () => {
  resetWorld();
  const s = ChatSessionManager.getOrCreate({
    uid: "uP",
    hrName: "王五",
    company: "丙公司",
  });
  ChatSessionManager.markIntroProgress(s.key, 1);
  const afterProgress = ChatSessionManager.findSession({ uid: "uP" });
  assert.equal(afterProgress.introSentCount, 1);
  assert.equal(afterProgress.introSent, false);

  ChatSessionManager.markIntroSent(s.key, 2);
  ChatSessionManager.markResumeSent(s.key);

  const stored = findStoredByUid("uP");
  assert.equal(stored.introSent, true);
  assert.equal(stored.introSentCount, 2);
  assert.equal(stored.resumeSent, true);
  assert.ok(
    state.hrInteractions.sentGreetingsHRs.has("王五-丙公司"),
    "应同步写入旧版 sentGreetingsHRs 兼容集合"
  );
  assert.ok(state.hrInteractions.sentResumeHRs.has("王五-丙公司"));

  const counts = ChatSessionManager.getSummaryCounts();
  assert.equal(counts.total, 1);
  assert.equal(counts.introSent, 1);
  assert.equal(counts.resumeSent, 1);
});

test("【F】旧版 Set 标记自动迁移到新会话记录", () => {
  resetWorld();
  state.hrInteractions.sentGreetingsHRs.add("张三-甲公司");
  state.hrInteractions.sentResumeHRs.add("张三-甲公司");
  const s = ChatSessionManager.getOrCreate({
    hrName: "张三",
    company: "甲公司",
  });
  assert.equal(s.introSent, true);
  assert.equal(s.introSentCount, 1);
  assert.equal(s.resumeSent, true);
  assert.equal(s.initiator, "user", "旧版已发招呼视为我方发起");
});

// ============================================================
// 【G】StorageManager / DeliveredRecordManager
// ============================================================

test("【G】StorageManager：字符串/对象存取与 addRecordWithLimit 淘汰", () => {
  resetWorld();
  StorageManager.setItem("objKey", { a: 1 });
  assert.deepEqual(StorageManager.getParsedItem("objKey"), { a: 1 });
  assert.equal(StorageManager.getItem("objKey"), '{"a":1}');
  assert.equal(StorageManager.getItem("missing", "dft"), "dft");

  const set = new Set();
  StorageManager.addRecordWithLimit("limitKey", "a", set, 3);
  StorageManager.addRecordWithLimit("limitKey", "b", set, 3);
  StorageManager.addRecordWithLimit("limitKey", "c", set, 3);
  StorageManager.addRecordWithLimit("limitKey", "a", set, 3);
  assert.deepEqual(StorageManager.getParsedItem("limitKey"), ["a", "b", "c"]);
  StorageManager.addRecordWithLimit("limitKey", "d", set, 3);
  assert.deepEqual(StorageManager.getParsedItem("limitKey"), ["b", "c", "d"]);
});

test("【G】DeliveredRecordManager：新增/去重/公司级查重/搜索/合并", () => {
  resetWorld();
  assert.equal(DeliveredRecordManager.makeKey("Front End", "ABC", "8-12K"), "front end|abc|8-12k");

  assert.equal(
    DeliveredRecordManager.isDelivered(""),
    false,
    "空公司名不误杀"
  );

  const first = DeliveredRecordManager.addRecord({
    title: "前端工程师",
    company: "甲公司",
    salary: "8-12K",
    location: "杭州",
    hrName: "张三",
  });
  assert.equal(first, true);

  const dup = DeliveredRecordManager.addRecord({
    title: "前端工程师",
    company: "甲公司",
    salary: "8-12K",
  });
  assert.equal(dup, false, "同 key 仅更新 lastAppliedAt");

  assert.equal(DeliveredRecordManager.getAll().length, 1);
  assert.equal(DeliveredRecordManager.isDelivered("甲公司"), true);
  assert.equal(DeliveredRecordManager.isDelivered(" 甲公司 ".trim()), true);
  assert.equal(DeliveredRecordManager.isDelivered("乙公司"), false);

  DeliveredRecordManager.addRecord({
    title: "后端开发",
    company: "甲公司",
    salary: "9-14K",
  });
  assert.equal(
    DeliveredRecordManager.isDelivered("甲公司"),
    true,
    "同公司任意职位均视为已投递"
  );
  assert.equal(DeliveredRecordManager.getAll().length, 2);

  const hits = DeliveredRecordManager.search("后端");
  assert.equal(hits.length, 1);
  assert.equal(hits[0].title, "后端开发");

  const merged = DeliveredRecordManager.mergeImported([
    {
      key: "前端工程师|甲公司|8-12k",
      title: "前端工程师",
      company: "甲公司",
      salary: "8-12k",
      firstAppliedAt: 100,
      lastAppliedAt: 200,
      location: "上海",
    },
    {
      key: "测试|乙公司|10-15k",
      title: "测试",
      company: "乙公司",
      salary: "10-15k",
      firstAppliedAt: 300,
      lastAppliedAt: 400,
    },
  ]);
  assert.equal(merged.added, 1);
  assert.equal(merged.updated, 1);
  assert.equal(merged.merged, 3, "本地2条 + 远端新增1条 = 3条");
  const all = DeliveredRecordManager.getAll();
  const mergedLocal = all.find((r) => r.company === "甲公司" && r.title === "前端工程师");
  assert.ok(mergedLocal.firstAppliedAt <= Date.now());
  assert.equal(mergedLocal.location, "杭州", "本地已有字段不被远端覆盖");
});

// ============================================================
// 【H】StatePersistence 读写与 WebDAV 密码加密
// ============================================================

test("【H】saveState/loadState 往返：关键词/薪资/模式/WebDAV 密码密文", () => {
  resetWorld();
  state.includeKeywords = ["java", "前端"];
  state.excludeKeywords = ["外包"];
  state.salaryMin = 8;
  state.salaryMax = 15;
  state.settings.dailyApplyLimit = 50;
  state.settings.communicationMode = "auto";
  state.webdav.url = "https://dav.example.com";
  state.webdav.username = "user01";
  state.webdav.password = "pass123";

  StatePersistence.saveState();

  assert.deepEqual(JSON.parse(env.storage.getItem("includeKeywords")), [
    "java",
    "前端",
  ]);
  assert.deepEqual(JSON.parse(env.storage.getItem("excludeKeywords")), [
    "外包",
  ]);
  assert.equal(env.storage.getItem("salaryMin"), "8");
  assert.equal(env.storage.getItem("salaryMax"), "15");
  assert.equal(env.storage.getItem("dailyApplyLimit"), "50");
  assert.equal(env.storage.getItem("communicationMode"), "auto");

  const enc = env.storage.getItem("webdavPasswordEnc");
  assert.ok(enc, "密码必须以密文落盘");
  assert.equal(enc.includes("pass123"), false, "密文中不得出现明文密码");

  state.includeKeywords = [];
  state.salaryMin = 0;
  state.salaryMax = 0;
  state.settings.communicationMode = "new-only";
  state.webdav.password = "";
  StatePersistence.loadState();

  assert.deepEqual(state.includeKeywords, ["java", "前端"]);
  assert.deepEqual(state.excludeKeywords, ["外包"]);
  assert.equal(state.salaryMin, 8);
  assert.equal(state.salaryMax, 15);
  assert.equal(state.settings.dailyApplyLimit, 50);
  assert.equal(state.settings.communicationMode, "auto");
  assert.equal(state.webdav.password, "pass123", "解密还原密码");
});

// ============================================================
// 【I】DOMCache 断连失效
// ============================================================

test("【I】DOMCache：元素断连后缓存失效重查，重挂后恢复", () => {
  resetWorld();
  const holder = env.document.createElement("div");
  env.document.body.appendChild(holder);
  const box = env.document.createElement("div");
  box.className = "cache-box";
  holder.appendChild(box);

  assert.equal(DOMCache.get(".cache-box"), box);
  assert.equal(DOMCache.getAll(".cache-box").length, 1);

  holder.removeChild(box);
  assert.equal(box.isConnected, false);
  assert.equal(
    DOMCache.get(".cache-box"),
    null,
    "断连元素必须使缓存失效并重查"
  );

  holder.appendChild(box);
  assert.equal(DOMCache.get(".cache-box"), box, "重新挂载后可再次命中");
  DOMCache.clear();
  assert.equal(DOMCache.get(".cache-box"), box);
});

// ============================================================
// 【J】PENDING_JOB_CONTEXT 多条队列精准消费
// ============================================================

test("【J】consumePendingJobContext：公司+职位精准匹配消费且互不串 JD", () => {
  resetWorld();
  const now = Date.now();
  env.storage.setItem(
    PENDING_KEY,
    JSON.stringify([
      { title: "前端工程师", company: "甲公司", salary: "8-12K", jd: "甲公司JD", ts: now },
      { title: "后端开发", company: "乙公司", salary: "9-14K", jd: "乙公司JD", ts: now },
    ])
  );

  let ctx = Core.consumePendingJobContext("乙公司", "后端开发");
  assert.equal(ctx.jd, "乙公司JD");
  assert.equal(ctx.company, "乙公司");

  const left = JSON.parse(env.storage.getItem(PENDING_KEY));
  assert.equal(left.length, 1);
  assert.equal(left[0].company, "甲公司");

  ctx = Core.consumePendingJobContext("甲公司", "");
  assert.equal(ctx.jd, "甲公司JD", "无职位名时按同公司最新一条兜底");
  assert.equal(env.storage.getItem(PENDING_KEY), null, "消费完应移除");
});

test("【J】consumePendingJobContext：不匹配不消费、TTL 过期剔除、公司名含 · 归一化", () => {
  resetWorld();
  env.storage.setItem(
    PENDING_KEY,
    JSON.stringify([{ title: "前端", company: "甲公司", jd: "A", ts: Date.now() }])
  );
  let ctx = Core.consumePendingJobContext("丙公司", "前端");
  assert.equal(ctx.jd, undefined, "不匹配的公司不得消费队列");
  assert.equal(JSON.parse(env.storage.getItem(PENDING_KEY)).length, 1);

  env.storage.setItem(
    PENDING_KEY,
    JSON.stringify([
      { title: "旧岗位", company: "过期公司", jd: "过期JD", ts: Date.now() - CONFIG.PENDING_JOB_CONTEXT_TTL_MS - 1000 },
      { title: "前端", company: "甲科技", jd: "新JD", ts: Date.now() },
    ])
  );
  ctx = Core.consumePendingJobContext("甲科技·杭州", "前端");
  assert.equal(ctx.jd, "新JD", "·地区后缀归一化后应精准命中");

  env.storage.setItem(
    PENDING_KEY,
    JSON.stringify([
      { title: "旧岗位", company: "过期公司", jd: "过期JD", ts: Date.now() - CONFIG.PENDING_JOB_CONTEXT_TTL_MS - 1000 },
    ])
  );
  ctx = Core.consumePendingJobContext("过期公司", "旧岗位");
  assert.equal(ctx.jd, undefined, "TTL 过期上下文必须剔除");
  assert.equal(env.storage.getItem(PENDING_KEY), null);
});

// ============================================================
// 【K】单会话状态机：我方先打招呼 -> 模板严格仅发一次
// ============================================================

test("【K】我方先打招呼：自动补发多段模板一次并永久落盘 introSent", async () => {
  resetWorld({
    chats: [
      {
        uid: "uD1",
        hrName: "陈一",
        company: "丁公司",
        jobTitle: "前端工程师",
        messages: [{ side: "myself", text: "你好" }],
      },
    ],
    activeUid: "uD1",
  });
  const token = startRun();
  try {
    const res = await HRInteractionManager.processConversation({
      uid: "uD1",
      hrName: "陈一",
      company: "丁公司",
      jobTitle: "前端工程师",
    });
    assert.equal(res.action, "sent_intro");
    assert.deepEqual(env.getSentTexts("uD1"), [G1, G2], "两段模板各发一次");

    const session = ChatSessionManager.findSession({ uid: "uD1" });
    assert.equal(session.introSent, true);
    assert.equal(session.introSentCount, 2);
    assert.equal(session.initiator, "user");

    const stored = findStoredByUid("uD1");
    assert.equal(stored.introSent, true, "introSent 必须落盘 localStorage");
    assert.equal(stored.introSentCount, 2);
    assert.ok(
      state.hrInteractions.sentGreetingsHRs.has("陈一-丁公司"),
      "同步兼容旧版集合"
    );
    assert.equal(DeliveredRecordManager.getAll().length, 1, "应写入已投递记录");
    assert.equal(state.chatStats.introSentCount, 1);

    const res2 = await HRInteractionManager.processConversation({
      uid: "uD1",
      hrName: "陈一",
      company: "丁公司",
      jobTitle: "前端工程师",
    });
    assert.equal(res2.action, "noop");
    assert.equal(env.getSentTexts("uD1").length, 2, "绝不重发第二次");

    StatePersistence.loadState();
    const res3 = await HRInteractionManager.processConversation({
      uid: "uD1",
      hrName: "陈一",
      company: "丁公司",
      jobTitle: "前端工程师",
    });
    assert.equal(res3.action, "noop");
    assert.equal(env.getSentTexts("uD1").length, 2, "重载状态后仍绝不重发");
  } finally {
    stopRun();
  }
});

// ============================================================
// 【L】单会话状态机：HR 主动打招呼 -> 跳过且绝不误标
// ============================================================

test("【L】HR 主动打招呼：不被动发模板/简历，即便对方连发 3 条也不误标 introSent", async () => {
  resetWorld({
    chats: [
      {
        uid: "uH1",
        hrName: "赵六",
        company: "戊公司",
        jobTitle: "测试工程师",
        messages: [
          { side: "friend", text: "您好，我们是戊公司的HR" },
          { side: "friend", text: "看到您在找测试的岗位" },
          { side: "friend", text: "方便聊聊吗" },
        ],
      },
    ],
    activeUid: "uH1",
  });
  const token = startRun();
  try {
    const res = await HRInteractionManager.processConversation({
      uid: "uH1",
      hrName: "赵六",
      company: "戊公司",
      jobTitle: "测试工程师",
    });
    assert.equal(res.action, "skipped_hr_initiated");

    const session = ChatSessionManager.findSession({ uid: "uH1" });
    assert.equal(session.initiator, "hr");
    assert.equal(session.introSent, false, "绝不误标 introSent");
    assert.equal(session.resumeSent, false);
    assert.equal(env.getSentTexts("uH1").length, 0);
    assert.equal(env.resumeSends, 0);
    assert.equal(env.cardClicks.length, 0);

    env.appendFriendMessage("uH1", "在吗？");
    const res2 = await HRInteractionManager.processConversation({
      uid: "uH1",
      hrName: "赵六",
      company: "戊公司",
      jobTitle: "测试工程师",
    });
    assert.equal(res2.action, "skipped_hr_initiated");
    assert.equal(
      ChatSessionManager.findSession({ uid: "uH1" }).introSent,
      false,
      "对方话再多也不误标已发模板"
    );
    assert.equal(env.getSentTexts("uH1").length, 0);
    assert.equal(env.resumeSends, 0);
  } finally {
    stopRun();
  }
});

// ============================================================
// 【M】模板断点续发与失败保进度
// ============================================================

test("【M】第2段发送失败：保留 introSentCount=1 进度，绝不误标已发完", async () => {
  resetWorld({
    chats: [
      {
        uid: "uF1",
        hrName: "钱二",
        company: "己公司",
        jobTitle: "前端工程师",
        messages: [{ side: "myself", text: "你好" }],
      },
    ],
    activeUid: "uF1",
  });
  const token = startRun();
  try {
    env.afterSend = () => {
      const input = env.document.getElementById("chat-input");
      if (input && input.parentNode) input.parentNode.removeChild(input);
    };

    const res = await HRInteractionManager.processConversation({
      uid: "uF1",
      hrName: "钱二",
      company: "己公司",
      jobTitle: "前端工程师",
    });
    assert.equal(res.action, "intro_incomplete");
    assert.deepEqual(env.getSentTexts("uF1"), [G1], "第1段已发出");

    const session = ChatSessionManager.findSession({ uid: "uF1" });
    assert.equal(session.introSentCount, 1);
    assert.equal(session.introSent, false, "未发完绝不打 introSent");

    StatePersistence.loadState();
    const stored = findStoredByUid("uF1");
    assert.equal(stored.introSentCount, 1, "断点进度已落盘");
    assert.equal(stored.introSent, false);
  } finally {
    stopRun();
  }
});

test("【M】断点续发恢复：第1段发出后第2段失败，恢复后仅补发第2段且不重发第1段", async () => {
  resetWorld({
    chats: [
      {
        uid: "uF1",
        hrName: "钱二",
        company: "己公司",
        jobTitle: "前端工程师",
        messages: [{ side: "myself", text: "你好" }],
      },
    ],
    activeUid: "uF1",
  });
  const token = startRun();
  try {
    env.afterSend = () => {
      const input = env.document.getElementById("chat-input");
      if (input && input.parentNode) input.parentNode.removeChild(input);
    };
    const res1 = await HRInteractionManager.processConversation({
      uid: "uF1",
      hrName: "钱二",
      company: "己公司",
      jobTitle: "前端工程师",
    });
    assert.equal(res1.action, "intro_incomplete");
    assert.deepEqual(env.getSentTexts("uF1"), [G1]);
    const session1 = ChatSessionManager.findSession({ uid: "uF1" });
    assert.equal(session1.introSentCount, 1);
    assert.equal(session1.introSent, false);

    // 恢复输入框，清除中断回调，重新处理应仅补发第 2 段
    env.afterSend = null;
    env.ensureEditor();
    const res2 = await HRInteractionManager.processConversation({
      uid: "uF1",
      hrName: "钱二",
      company: "己公司",
      jobTitle: "前端工程师",
    });
    assert.equal(res2.action, "sent_intro", "断点续发必须顺利完成剩余段落发送");
    assert.deepEqual(
      env.getSentTexts("uF1"),
      [G1, G2],
      "恢复后只补发第 2 段，绝不重发第 1 段"
    );
    const session2 = ChatSessionManager.findSession({ uid: "uF1" });
    assert.equal(session2.introSent, true, "全部段落完成后永久打标 introSent=true");
    assert.equal(session2.introSentCount, 2);
  } finally {
    stopRun();
  }
});

test("【M】断点续发正向用例：历史仅含已发第1段时，恢复后只补发第2段且不重发第1段", async () => {
  resetWorld({
    chats: [
      {
        uid: "uF3",
        hrName: "冯七",
        company: "申公司",
        jobTitle: "前端工程师",
        // 中断现场：我方聊天记录里只有已发出的第1段模板（无多余闲聊消息）
        messages: [{ side: "myself", text: G1 }],
      },
    ],
    activeUid: "uF3",
  });
  const token = startRun();
  try {
    // 模拟上一轮中断遗留的断点进度：第1段已发出并逐条落盘 introSentCount=1
    const pre = ChatSessionManager.getOrCreate({
      uid: "uF3",
      hrName: "冯七",
      company: "申公司",
      jobTitle: "前端工程师",
    });
    ChatSessionManager.markIntroProgress(pre.key, 1);

    const res = await HRInteractionManager.processConversation({
      uid: "uF3",
      hrName: "冯七",
      company: "申公司",
      jobTitle: "前端工程师",
    });
    assert.equal(res.action, "sent_intro");
    assert.deepEqual(
      env.getSentTexts("uF3"),
      [G2],
      "断点续发只补发第2段，绝不重发第1段"
    );

    const session = ChatSessionManager.findSession({ uid: "uF3" });
    assert.equal(session.introSent, true, "补发完成后打 introSent 标记");
    assert.equal(session.introSentCount, 2);

    const stored = findStoredByUid("uF3");
    assert.equal(stored.introSent, true, "introSent 落盘");
    assert.equal(stored.introSentCount, 2, "进度按实际段数落盘");
  } finally {
    stopRun();
  }
});

test("【M】清空 localStorage 后靠聊天历史对账自愈，绝不重发模板", async () => {
  resetWorld({
    chats: [
      {
        uid: "uF2",
        hrName: "孙三",
        company: "辛公司",
        jobTitle: "前端工程师",
        messages: [
          { side: "myself", text: "你好" },
          { side: "myself", text: G1 },
          { side: "myself", text: G2 },
        ],
      },
    ],
    activeUid: "uF2",
  });
  const token = startRun();
  try {
    env.storage.removeItem(CHAT_SESSIONS_KEY);
    state.hrInteractions.sentGreetingsHRs.clear();
    env.storage.setItem(CONFIG.STORAGE_KEYS.SENT_GREETINGS_HRS, "[]");
    ChatSessionManager.reload();

    const res = await HRInteractionManager.processConversation({
      uid: "uF2",
      hrName: "孙三",
      company: "辛公司",
      jobTitle: "前端工程师",
    });
    assert.equal(res.action, "noop", "历史对账后应视为已发，不再发送");
    assert.equal(env.getSentTexts("uF2").length, 0, "本次绝不补发任何模板");

    const session = ChatSessionManager.findSession({ uid: "uF2" });
    assert.equal(session.introSent, true, "对账自愈补打 introSent 标记");
    assert.ok(
      env.getLogs().some((l) => l.includes("历史对账")),
      "应输出历史对账日志"
    );
  } finally {
    stopRun();
  }
});

// ============================================================
// 【N】拒绝静默（含 P0「简历+拒绝」回归）
// ============================================================

test("【N】检测到拒绝：永久标记静默，已发简历也绝不触发", async () => {
  resetWorld({
    chats: [
      {
        uid: "uR1",
        hrName: "周八",
        company: "壬公司",
        jobTitle: "后端开发",
        messages: [
          { side: "myself", text: G1 },
          { side: "myself", text: G2 },
          { side: "friend", text: "感谢您的简历，目前不太合适" },
        ],
      },
    ],
    activeUid: "uR1",
  });
  const token = startRun();
  try {
    const res = await HRInteractionManager.processConversation({
      uid: "uR1",
      hrName: "周八",
      company: "壬公司",
      jobTitle: "后端开发",
    });
    assert.equal(res.action, "marked_rejected");

    const session = ChatSessionManager.findSession({ uid: "uR1" });
    assert.equal(session.rejected, true);
    assert.ok(session.rejectReason.includes("不合适") || session.rejectReason.length > 0);
    assert.ok(session.rejectedAt > 0);
    assert.ok(session.lastFriendMsgSig, "应记录拒绝消息指纹");

    assert.equal(env.getSentTexts("uR1").length, 0, "拒绝后零发送");
    assert.equal(env.resumeSends, 0, "既含简历又含拒绝 -> 绝不发简历");
    assert.equal(env.cardClicks.length, 0);
    assert.equal(state.chatStats.rejectedSkippedCount, 1);

    const stored = findStoredByUid("uR1");
    assert.equal(stored.rejected, true, "拒绝标记落盘");

    const res2 = await HRInteractionManager.processConversation({
      uid: "uR1",
      hrName: "周八",
      company: "壬公司",
      jobTitle: "后端开发",
    });
    assert.equal(res2.action, "skipped_rejected");
    assert.equal(state.chatStats.rejectedSkippedCount, 2);
    assert.equal(env.getSentTexts("uR1").length, 0);
    assert.equal(env.resumeSends, 0);
  } finally {
    stopRun();
  }
});

test("【N】系统提示拒绝（职位已关闭）也会被标记静默", async () => {
  resetWorld({
    chats: [
      {
        uid: "uR2",
        hrName: "吴九",
        company: "癸公司",
        jobTitle: "测试工程师",
        messages: [
          { side: "myself", text: "你好" },
          { side: "system", text: "该职位已关闭" },
        ],
      },
    ],
    activeUid: "uR2",
  });
  const token = startRun();
  try {
    const res = await HRInteractionManager.processConversation({
      uid: "uR2",
      hrName: "吴九",
      company: "癸公司",
      jobTitle: "测试工程师",
    });
    assert.equal(res.action, "marked_rejected");
    const session = ChatSessionManager.findSession({ uid: "uR2" });
    assert.equal(session.rejected, true);
    assert.ok(session.rejectReason.includes("职位已关闭"));
    assert.equal(env.getSentTexts("uR2").length, 0);
  } finally {
    stopRun();
  }
});

test("【N】未运行时 processConversation 直接返回 stopped", async () => {
  resetWorld();
  const res = await HRInteractionManager.processConversation({
    uid: "x",
    hrName: "a",
    company: "b",
  });
  assert.equal(res.action, "stopped");
});

// ============================================================
// 【O】对方要简历自动发（仅发一次）
// ============================================================

test("【O】文字要简历：自动发附件简历一次，二次扫到绝不重复发", async () => {
  resetWorld({
    chats: [
      {
        uid: "uW1",
        hrName: "郑一",
        company: "子丑公司",
        jobTitle: "前端工程师",
        messages: [
          { side: "myself", text: "你好" },
          { side: "friend", text: "你好" },
          { side: "friend", text: "方便的话" },
          { side: "friend", text: "发份简历" },
        ],
      },
    ],
    activeUid: "uW1",
  });
  const token = startRun();
  try {
    const res = await HRInteractionManager.processConversation({
      uid: "uW1",
      hrName: "郑一",
      company: "子丑公司",
      jobTitle: "前端工程师",
    });
    assert.equal(res.action, "sent_resume_on_request");
    assert.equal(env.resumeSends, 1);
    assert.equal(env.getClicks("uW1", "resume_confirm").length, 1);

    const session = ChatSessionManager.findSession({ uid: "uW1" });
    assert.equal(session.resumeSent, true);
    assert.ok(session.resumeSentAt > 0);
    const stored = findStoredByUid("uW1");
    assert.equal(stored.resumeSent, true, "resumeSent 落盘");
    assert.ok(
      state.hrInteractions.sentResumeHRs.has("郑一-子丑公司"),
      "同步兼容旧版集合"
    );

    const res2 = await HRInteractionManager.processConversation({
      uid: "uW1",
      hrName: "郑一",
      company: "子丑公司",
      jobTitle: "前端工程师",
    });
    assert.equal(res2.action, "resume_already_sent");
    assert.equal(env.resumeSends, 1, "二次扫到绝不重复发");
    assert.equal(env.getSentTexts("uW1").length, 0);
  } finally {
    stopRun();
  }
});

test("【O】analyzeResumeRequest：发个cv / 跨句合并 / 最新求简历卡片命中", () => {
  assert.equal(
    ChatIntentAnalyzer.analyzeResumeRequest({ friendMessages: ["发个cv看看"] })
      .requested,
    true
  );
  assert.equal(
    ChatIntentAnalyzer.analyzeResumeRequest({
      friendMessages: ["方便的话", "发份简历"],
    }).requested,
    true
  );
  const cross = ChatIntentAnalyzer.analyzeResumeRequest({
    friendMessages: ["发一份", "简历"],
  });
  assert.equal(
    cross.requested,
    true,
    "两句分开都不命中、合并后命中（跨句表达）"
  );
  assert.ok(cross.reason.includes("连续消息"));

  const viaCard = ChatIntentAnalyzer.analyzeResumeRequest({
    friendMessages: [],
    cards: [
      {
        text: "请求发送简历附件",
        cardType: "resume",
        direction: "friend",
        isRecent: true,
        hasAgreeBtn: true,
      },
    ],
  });
  assert.equal(viaCard.requested, true);
  assert.equal(viaCard.viaCard, true);
  assert.equal(viaCard.cardType, "resume");
});

test("【O】旧求简历卡片（isRecent=false）不触发发简历", async () => {
  resetWorld({
    chats: [
      {
        uid: "uO1",
        hrName: "冯二",
        company: "寅公司",
        jobTitle: "前端工程师",
        messages: [
          { side: "myself", text: "你好" },
          { side: "friend", cardText: "请求发送简历附件", agreeText: "同意" },
          { side: "myself", text: "稍后回复您" },
        ],
      },
    ],
    activeUid: "uO1",
  });
  const token = startRun();
  try {
    const res = await HRInteractionManager.processConversation({
      uid: "uO1",
      hrName: "冯二",
      company: "寅公司",
      jobTitle: "前端工程师",
    });
    assert.equal(env.cardClicks.length, 0, "旧卡片绝不点击同意");
    assert.equal(env.resumeSends, 0);
    assert.equal(res.action, "sent_intro", "旧卡片之外走正常模板流程");
  } finally {
    stopRun();
  }
});

test("【O】「不用发简历 / 已收到简历 / 简历发你了」绝不触发发简历", () => {
  const declines = [
    "已收到你的简历了，写得不错",
    "不用发简历，后续有消息再联系",
    "简历发你了，注意查收",
  ];
  for (const msg of declines) {
    const r = ChatIntentAnalyzer.analyzeResumeRequest({
      friendMessages: ["你好", msg],
    });
    assert.equal(r.requested, false, `不应触发送简历: ${msg}`);
  }

  const blockedCard = ChatIntentAnalyzer.analyzeResumeRequest({
    friendMessages: ["不用再发简历，谢谢"],
    cards: [
      {
        text: "请求发送简历",
        cardType: "resume",
        direction: "friend",
        isRecent: true,
        hasAgreeBtn: true,
      },
    ],
  });
  assert.equal(
    blockedCard.requested,
    false,
    "对方最新明确拒收简历时，连卡片也不点"
  );
});

test("【O】最新求简历卡片：点同意一次并持久化，绝不重复点击", async () => {
  resetWorld({
    chats: [
      {
        uid: "uC1",
        hrName: "褚三",
        company: "卯公司",
        jobTitle: "前端工程师",
        messages: [
          { side: "myself", text: "你好" },
          { side: "friend", cardText: "请求发送简历附件", agreeText: "同意" },
        ],
      },
    ],
    activeUid: "uC1",
  });
  const token = startRun();
  try {
    const res = await HRInteractionManager.processConversation({
      uid: "uC1",
      hrName: "褚三",
      company: "卯公司",
      jobTitle: "前端工程师",
    });
    assert.equal(res.action, "sent_resume_on_request");
    assert.equal(env.cardClicks.length, 1, "卡片同意恰好点击一次");
    assert.equal(env.resumeSends, 0, "点卡片路径不重复走弹窗发简历");

    const session = ChatSessionManager.findSession({ uid: "uC1" });
    assert.equal(session.resumeSent, true);
    const firstSentAt = session.resumeSentAt;

    const res2 = await HRInteractionManager.processConversation({
      uid: "uC1",
      hrName: "褚三",
      company: "卯公司",
      jobTitle: "前端工程师",
    });
    assert.equal(env.cardClicks.length, 1, "二次扫到绝不重复点同意");
    assert.equal(env.resumeSends, 0);
    const session2 = ChatSessionManager.findSession({ uid: "uC1" });
    assert.equal(session2.resumeSent, true);
    assert.equal(session2.resumeSentAt, firstSentAt, "重复对账不刷新时间戳");
  } finally {
    stopRun();
  }
});

test("【O】非简历类交换微信卡片：默认 autoAgreeExchangeContact=false 不误点", async () => {
  resetWorld({
    chats: [
      {
        uid: "uX1",
        hrName: "卫四",
        company: "辰公司",
        jobTitle: "前端工程师",
        messages: [
          { side: "myself", text: G1 },
          { side: "myself", text: G2 },
          { side: "friend", cardText: "交换微信联系方式", agreeText: "同意" },
        ],
      },
    ],
    activeUid: "uX1",
  });
  const token = startRun();
  try {
    const res = await HRInteractionManager.processConversation({
      uid: "uX1",
      hrName: "卫四",
      company: "辰公司",
      jobTitle: "前端工程师",
    });
    assert.equal(res.action, "noop");
    assert.equal(env.cardClicks.length, 0, "默认配置绝不误点交换卡片");

    const contactCard = ChatIntentAnalyzer.findContactExchangeCard([
      { cardType: "resume", hasAgreeBtn: true },
      { cardType: "contact", hasAgreeBtn: true },
    ]);
    assert.ok(contactCard);
    assert.equal(contactCard.cardType, "contact");
    assert.equal(ChatIntentAnalyzer.findContactExchangeCard([]), null);

    state.settings.autoAgreeExchangeContact = true;
    const res2 = await HRInteractionManager.processConversation({
      uid: "uX1",
      hrName: "卫四",
      company: "辰公司",
      jobTitle: "前端工程师",
    });
    assert.equal(res2.action, "agreed_contact_card");
    assert.equal(env.cardClicks.length, 1);
    assert.equal(env.cardClicks[0].cardText, "交换微信联系方式");
  } finally {
    state.settings.autoAgreeExchangeContact = false;
    stopRun();
  }
});

// ============================================================
// 【P】仅新消息模式集成
// ============================================================

test("【P】仅新消息：新冒出我方刚打招呼会话补发模板；已拒绝/HR主动零点击；未读求简历自动发", async () => {
  resetWorld({
    chats: [
      {
        uid: "uA1",
        hrName: "林一",
        company: "A公司",
        jobTitle: "前端工程师",
        messages: [{ side: "myself", text: "你好" }],
      },
      {
        uid: "uB1",
        hrName: "林二",
        company: "B公司",
        jobTitle: "后端开发",
        messages: [
          { side: "myself", text: "你好" },
          { side: "friend", text: "不好意思，不太合适" },
        ],
      },
      {
        uid: "uC9",
        hrName: "林三",
        company: "C公司",
        jobTitle: "测试工程师",
        messages: [
          { side: "friend", text: "您好，我们是C公司的HR" },
          { side: "friend", text: "看到您在找测试的岗位" },
          { side: "friend", text: "方便聊聊吗" },
        ],
      },
    ],
    activeUid: "uA1",
  });

  const rejSession = ChatSessionManager.getOrCreate(
    baseInfo("uB1", "林二", "B公司", "后端开发")
  );
  ChatSessionManager.markRejected(rejSession.key, "不好意思，不太合适", "");
  const hrSession = ChatSessionManager.getOrCreate(
    baseInfo("uC9", "林三", "C公司", "测试工程师")
  );
  ChatSessionManager.markInitiator(hrSession.key, "hr");

  const token = startRun();
  try {
    await Core.runNewOnlyCycle(token);
    assert.deepEqual(env.getSentTexts("uA1"), [G1, G2], "首轮核验激活会话并补发模板");
    assert.equal(env.getClicks("uA1", "open_chat").length, 0, "首轮激活会话已打开，无需点击");

    const uD1 = {
      uid: "uD1",
      hrName: "林四",
      company: "D公司",
      jobTitle: "前端工程师",
      messages: [{ side: "myself", text: "你好" }],
    };
    const ordered = [uD1];
    for (const c of env.chats.values()) ordered.push(JSON.parse(JSON.stringify(c)));
    env.chats.clear();
    for (const c of ordered) env.chats.set(c.uid, c);
    env.buildChatPage("uA1");

    await Core.runNewOnlyCycle(token);
    assert.deepEqual(env.getSentTexts("uD1"), [G1, G2], "新冒出的我方打招呼会话补发一次模板");
    assert.equal(env.getClicks("uD1", "open_chat").length, 1);
    assert.equal(
      ChatSessionManager.findSession({ uid: "uD1" }).introSent,
      true
    );

    env.setUnread("uA1", 1);
    env.appendFriendMessage("uA1", "发份简历看看");

    await Core.runNewOnlyCycle(token);
    assert.equal(env.resumeSends, 1, "未读求简历 -> 自动发附件简历");
    assert.equal(env.getClicks("uA1", "resume_confirm").length, 1);
    const uA1Session = ChatSessionManager.findSession({ uid: "uA1" });
    assert.equal(uA1Session.resumeSent, true);
    assert.equal(uA1Session.introSent, true);
    assert.equal(env.getSentTexts("uA1").length, 2, "发简历不额外重发模板");

    await Core.runNewOnlyCycle(token);
    assert.equal(env.resumeSends, 1, "重复扫描绝不重复发简历");
    assert.equal(env.getSentTexts("uA1").length, 2);
    assert.equal(env.getSentTexts("uD1").length, 2);

    assert.equal(env.getClicks("uB1", "open_chat").length, 0, "已拒绝会话全程零点击");
    assert.equal(env.getClicks("uC9", "open_chat").length, 0, "HR 主动搭讪会话全程零点击");
  } finally {
    stopRun();
  }
});

// ============================================================
// 【Q】自动轮询模式集成 + 零无效点击预过滤
// ============================================================

test("【Q】自动轮询：混合列表按序处理，预过滤零无效点击", async () => {
  const uSPreview = G2;
  resetWorld({
    chats: [
      {
        uid: "uU1",
        hrName: "高尤",
        company: "U公司",
        jobTitle: "前端工程师",
        unread: 2,
        messages: [
          { side: "myself", text: "你好" },
          { side: "friend", text: "发份简历看看" },
        ],
      },
      {
        uid: "uI1",
        hrName: "高奈",
        company: "I公司",
        jobTitle: "后端开发",
        messages: [{ side: "myself", text: "你好" }],
      },
      {
        uid: "uS1",
        hrName: "高斯",
        company: "S公司",
        jobTitle: "运维工程师",
        messages: [
          { side: "myself", text: "你好" },
          { side: "myself", text: G1 },
          { side: "myself", text: G2 },
        ],
      },
      {
        uid: "uR9",
        hrName: "高德",
        company: "R公司",
        jobTitle: "测试工程师",
        messages: [
          { side: "myself", text: "你好" },
          { side: "friend", text: "很遗憾，不合适" },
        ],
      },
      {
        uid: "uH9",
        hrName: "高举",
        company: "H公司",
        jobTitle: "产品经理",
        messages: [
          { side: "friend", text: "您好，我们是H公司的HR" },
          { side: "friend", text: "看到您在找产品的岗位" },
          { side: "friend", text: "方便聊聊吗" },
        ],
      },
    ],
    activeUid: "uH9",
    settings: { communicationMode: "auto" },
  });

  const sSession = ChatSessionManager.getOrCreate(
    baseInfo("uS1", "高斯", "S公司", "运维工程师")
  );
  ChatSessionManager.markIntroSent(sSession.key, 2);
  ChatSessionManager.update(sSession.key, {
    lastPreviewSig: uSPreview,
    lastCheckedAt: Date.now(),
  });
  const rSession = ChatSessionManager.getOrCreate(
    baseInfo("uR9", "高德", "R公司", "测试工程师")
  );
  ChatSessionManager.markRejected(rSession.key, "很遗憾，不合适", "");
  const hSession = ChatSessionManager.getOrCreate(
    baseInfo("uH9", "高举", "H公司", "产品经理")
  );
  ChatSessionManager.markInitiator(hSession.key, "hr");

  const items = Core.getChatListItems();
  assert.equal(items.length, 5);
  const byUid = {};
  for (const it of items) byUid[it.uid] = it;

  assert.equal(Core._shouldInspectInPoll(byUid.uU1).reason, "unread");
  assert.equal(Core._shouldInspectInPoll(byUid.uI1).reason, "need_intro");
  assert.equal(
    Core._shouldInspectInPoll(byUid.uS1).reason,
    "idle_no_change",
    "已发模板且预览无变化 -> 零点击跳过"
  );
  assert.equal(Core._shouldInspectInPoll(byUid.uR9).reason, "rejected");
  assert.equal(Core._shouldInspectInPoll(byUid.uH9).reason, "hr_initiated");

  const token = startRun();
  try {
    await Core.runAutoPollCycle(token);

    assert.equal(env.resumeSends, 1, "未读求简历 -> 自动发简历");
    assert.equal(env.getClicks("uU1", "resume_confirm").length, 1);
    assert.deepEqual(env.getSentTexts("uI1"), [G1, G2], "待发模板会话补发一次");
    assert.equal(env.getSentTexts("uS1").length, 0, "无变化会话不发送");

    const clicks = env.clickLog.filter((c) => c.type === "open_chat");
    assert.equal(clicks.length, 2, "仅切入 2 个需要检查的会话");
    const clickUids = clicks.map((c) => c.uid);
    assert.ok(clickUids.includes("uU1") && clickUids.includes("uI1"));
    assert.ok(
      clickUids.indexOf("uU1") < clickUids.indexOf("uI1"),
      "未读会话必须优先处理"
    );
    assert.equal(clickUids.includes("uS1"), false);
    assert.equal(clickUids.includes("uR9"), false, "已拒绝零点击");
    assert.equal(clickUids.includes("uH9"), false, "HR 主动零点击");

    assert.equal(
      ChatSessionManager.findSession({ uid: "uU1" }).resumeSent,
      true
    );
    assert.equal(
      ChatSessionManager.findSession({ uid: "uI1" }).introSent,
      true
    );
    assert.equal(state.chatStats.pollRound, 1);

    const summary = env.getLogs().find((l) => l.includes("第 1 轮自动轮询完成"));
    assert.ok(summary, "应输出轮询统计");
    assert.ok(summary.includes("扫描 5 人"), summary);
    assert.ok(summary.includes("切入 2 人"), summary);
    assert.ok(summary.includes("发模板 1"), summary);
    assert.ok(summary.includes("发简历 1"), summary);
    assert.ok(summary.includes("跳过拒绝 1"), summary);
    assert.ok(summary.includes("跳过HR主动 1"), summary);
    assert.ok(summary.includes("无变化 1"), summary);
  } finally {
    stopRun();
  }
});

// ============================================================
// 【R】toggleChatProcess 生命周期
// ============================================================

test("【R】toggleChatProcess：启动与停止生命周期", async () => {
  resetWorld({ chats: [], activeUid: null });

  assert.equal(state.isRunning, false);
  toggleChatProcess();
  assert.equal(state.isRunning, true);
  assert.equal(
    state.chatStats.currentAction,
    "监听新发起与回复",
    "new-only 模式描述"
  );
  await new Promise((r) => setTimeout(r, 80));

  toggleChatProcess();
  assert.equal(state.isRunning, false);
  assert.equal(state.chatStats.currentAction, "待命");
  assert.equal(Core.messageObserver, null, "停止后 observer 已断开");
  await new Promise((r) => setTimeout(r, 60));
});

test("【R】UI 基础导出可用且状态栏/按钮方法在无面板时不抛错", () => {
  resetWorld();
  assert.equal(typeof UI.updateStatusBar, "function");
  assert.equal(typeof UI.updateControlButtonState, "function");
  assert.equal(typeof UI.setActivePanelTab, "function");
  UI.updateStatusBar();
  UI.updateControlButtonState();
  UI.setActivePanelTab("log");
  assert.equal(state.ui.activePanelTab, "log");
});

// ============================================================
// 【S】真机 DOM 切换会话回归（无 .name 类、点击 .figure、旧选中不干扰）
// ============================================================

test("【S】真机回归：右侧头部无 .name 类（仅 .top-info 文本）且左侧旧项保留 selected 时，仍能成功切换并补发模板", async () => {
  resetWorld({
    chats: [
      {
        uid: "uOld",
        hrName: "旧联系人",
        company: "旧公司",
        jobTitle: "前端工程师",
        messages: [{ side: "myself", text: "你好" }],
      },
      {
        uid: "uTarget",
        hrName: "余定宽",
        company: "豪雅集团",
        jobTitle: "前端工程师",
        messages: [{ side: "myself", text: "您好，对该岗位很感兴趣" }],
      },
    ],
    activeUid: "uOld",
  });

  // 模拟真机 BOSS DOM：右侧顶部 .top-info 里没有 .name 类，只有纯 span 文本
  const conv = env.document.querySelector(".chat-conversation");
  const origBase = conv.querySelector(".base-info");
  if (origBase && origBase.parentNode) origBase.parentNode.removeChild(origBase);
  const topInfo = env.document.createElement("div");
  topInfo.className = "top-info";
  topInfo.textContent = "旧联系人 · 旧公司";
  conv.insertBefore(topInfo, conv.firstChild);

  const items = Core.getChatListItems();
  const targetItem = items.find((i) => i.hrName === "余定宽");
  assert.ok(targetItem, "应找到目标联系人");
  assert.equal(
    targetItem.clickTarget.classList.contains("figure"),
    true,
    "clickTarget 必须优先指向 .figure"
  );

  // 点击 .figure 时把右侧 .top-info 文本切为目标 HR（模拟真机切窗，且不依赖左侧选中 class）
  targetItem.clickTarget.addEventListener("click", () => {
    topInfo.textContent = "余定宽 · 豪雅集团 · 招聘经理";
  });

  const token = startRun();
  try {
    const switched = await Core.switchToChatItem(targetItem, token);
    assert.equal(switched, true, "右侧 .top-info 含目标姓名时必须立即判定切换成功");

    const res = await HRInteractionManager.processConversation({
      uid: targetItem.uid,
      hrName: targetItem.hrName,
      company: targetItem.company,
      jobTitle: targetItem.jobTitle,
    });
    assert.equal(res.action, "sent_intro", "切换成功后应自动补发模板话语");
    assert.deepEqual(env.getSentTexts("uTarget"), [G1, G2]);
  } finally {
    stopRun();
  }
});

test("【S】真机回归：右侧头部明确仍显示旧 HR 且未切换时，switchToChatItem 坚决超时拦截绝不发错人", async () => {
  resetWorld({
    chats: [
      {
        uid: "uStay",
        hrName: "留守HR",
        company: "旧公司",
        jobTitle: "前端工程师",
        messages: [{ side: "myself", text: "你好" }],
      },
      {
        uid: "uBroken",
        hrName: "谈建龙",
        company: "湖北省团卓越科技",
        jobTitle: "前端工程师",
        messages: [{ side: "myself", text: "你好" }],
      },
    ],
    activeUid: "uStay",
  });

  // 缩短超时时间加速测试，并阻止列表项点击真正切换右侧
  const oldTimeout = CONFIG.CHAT.SWITCH_CHAT_TIMEOUT_MS;
  CONFIG.CHAT.SWITCH_CHAT_TIMEOUT_MS = 700;

  const items = Core.getChatListItems();
  const brokenItem = items.find((i) => i.hrName === "谈建龙");
  // 替换模拟点击为空操作，模拟切人失败（右侧仍停留于 留守HR）
  const origSwitch = env.switchActiveChat;
  brokenItem.element._listeners.set("click", []);
  brokenItem.clickTarget._listeners.set("click", []);
  const wrap = brokenItem.element.querySelector(".friend-content-warp");
  if (wrap) wrap._listeners.set("click", []);

  const token = startRun();
  try {
    const switched = await Core.switchToChatItem(brokenItem, token);
    assert.equal(switched, false, "右侧仍为旧 HR 时绝不允许误判成功");
    const warnLog = env.getLogs().find((l) => l.includes("切换会话超时") && l.includes("右侧头部:留守HR"));
    assert.ok(warnLog, "超时日志应包含详尽右侧头部诊断信息");
    assert.equal(env.getSentTexts("uStay").length, 0, "绝不向旧窗口发错消息");
  } finally {
    CONFIG.CHAT.SWITCH_CHAT_TIMEOUT_MS = oldTimeout;
    env.switchActiveChat = origSwitch;
    stopRun();
  }
});

test("【S】双端并发覆盖与速度档位：手机端刚打招呼延迟同步空会话 -> 短冷却自动复检补发模板且速度档位生效", async () => {
  resetWorld({
    chats: [
      {
        uid: "uMobile",
        hrName: "手机端HR",
        company: "双端科技",
        jobTitle: "前端工程师",
        messages: [], // 模拟手机端刚点立即沟通，首条消息尚未通过 WebSocket 同步下来
      },
    ],
    activeUid: "uMobile",
  });

  state.settings.chatSpeedMode = "fast";
  assert.equal(Core.getChatSpeedProfile().label, "极速");
  assert.ok(
    Core.getChatSpeedProfile().afterSkipMs <
      CONFIG.CHAT.SPEED_PROFILES.balanced.afterSkipMs
  );

  const token = startRun();
  try {
    // 第 1 次检查：空会话，不误打 introSent，记录 emptyRetryCount=1
    const r1 = await HRInteractionManager.processConversation({
      uid: "uMobile",
      hrName: "手机端HR",
      company: "双端科技",
      jobTitle: "前端工程师",
    });
    assert.equal(r1.action, "skipped_empty_chat");
    const s1 = ChatSessionManager.findSession({ uid: "uMobile" });
    assert.equal(s1.emptyRetryCount, 1);
    assert.equal(s1.introSent, false);

    // 模拟 0.5 秒后手机端首条打招呼同步到达，且超过空会话重试冷却（即便不是首次扫描、无未读红点，也能靠 canRetryEmpty 复检命中）
    const mobileChat = env.chats.get("uMobile");
    env.appendMyselfMessage(mobileChat, { text: "您好，我对贵司岗位非常感兴趣" });
    env.setLastMsg("uMobile", "您好，我对贵司岗位非常感兴趣");
    Core._initialActiveChecked = true;
    const itemBefore = Core.getChatListItems().find((i) => i.uid === "uMobile");
    Core._seenListPreviews.set(itemBefore.key, itemBefore.previewSig);
    ChatSessionManager.update(s1.key, {
      lastCheckedAt: Date.now() - 3000,
    });

    // 仅新消息扫描应自动通过空会话复检（优先级 4）并补发 1 次模板
    await Core.runNewOnlyCycle(token);
    assert.deepEqual(env.getSentTexts("uMobile"), [G1, G2]);
    assert.equal(ChatSessionManager.findSession({ uid: "uMobile" }).introSent, true);
  } finally {
    state.settings.chatSpeedMode = "balanced";
    stopRun();
  }
});

test("【S】均衡版 5 条自定义消息强事务：必须全部发完并确认上屏才切下一个会话（含 btn-disabled 延迟解锁与第 3 条丢包自动重试）", async () => {
  const M = [
    "第1条：您好，我非常关注贵司的前端岗位",
    "第2条：我有扎实的全栈项目与工程化实战经验",
    "第3条：熟悉 Vue / React 与 TypeScript 性能优化",
    "第4条：附件简历已整理好，随时可以发您审阅",
    "第5条：期待有机会进一步沟通细节，谢谢！",
  ];

  resetWorld({
    chats: [
      {
        uid: "uTx1",
        hrName: "事务HR甲",
        company: "甲科技",
        jobTitle: "高级前端",
        messages: [{ side: "myself", text: "您好，我对贵司这个岗位很感兴趣" }],
      },
      {
        uid: "uTx2",
        hrName: "事务HR乙",
        company: "乙科技",
        jobTitle: "前端开发",
        messages: [{ side: "myself", text: "您好，方便了解一下岗位要求吗" }],
      },
    ],
    activeUid: "uTx1",
  });

  state.settings.chatSpeedMode = "balanced";
  state.settings.greetingsList = M.map((content, i) => ({
    id: `tx_${i + 1}`,
    content,
  }));

  // 模拟 BOSS 真机特性：
  // 1) 发送按钮在收到 input 后延迟 90ms 才移除 btn-disabled
  // 2) uTx1 的第 3 条首次点击触发偶发吞包（只清输入框，不渲染气泡），验证不会误判成功且事务内自动重试补发
  const origInput = env.document.getElementById("chat-input");
  const origSendBtn = env.document.querySelector(".btn-send");
  origSendBtn.classList.add("btn-disabled");
  origInput.addEventListener("input", () => {
    origSendBtn.classList.add("btn-disabled");
    setTimeout(() => {
      origSendBtn.classList.remove("btn-disabled");
    }, 90);
  });

  let droppedThirdOnce = false;
  const origClickListeners = Array.from(origSendBtn._listeners.get("click") || []);
  origSendBtn._listeners.set("click", [
    (e) => {
      if (origSendBtn.classList.contains("btn-disabled")) return;
      const curText = String(origInput.textContent || "").trim();
      if (
        env.activeUid === "uTx1" &&
        !droppedThirdOnce &&
        curText === M[2]
      ) {
        droppedThirdOnce = true;
        // 模拟被 BOSS 吞包：清空输入框但不上屏任何气泡
        origInput.textContent = "";
        return;
      }
      for (const fn of origClickListeners) fn(e);
    },
  ]);

  let uTx1SentWhenSwitchingTo2 = -1;
  const origOpenChat = env.openChat;
  env.openChat = (uid) => {
    if (uid === "uTx2" && uTx1SentWhenSwitchingTo2 === -1) {
      uTx1SentWhenSwitchingTo2 = env.getSentTexts("uTx1").length;
    }
    return origOpenChat(uid);
  };

  const token = startRun();
  try {
    await Core.runNewOnlyCycle(token);

    assert.equal(droppedThirdOnce, true, "应确实触发了第 3 条首次吞包场景");
    assert.equal(
      uTx1SentWhenSwitchingTo2,
      5,
      "切换到下一个会话 uTx2 的瞬间，uTx1 的 5 条自定义消息必须已经 100% 全部发完"
    );
    assert.deepEqual(
      env.getSentTexts("uTx1"),
      M,
      "uTx1 必须按序完整发出全部 5 条，一条不少、一条不重"
    );
    assert.deepEqual(
      env.getSentTexts("uTx2"),
      M,
      "uTx2 也必须按序完整发出全部 5 条"
    );
    assert.equal(ChatSessionManager.findSession({ uid: "uTx1" }).introSent, true);
    assert.equal(ChatSessionManager.findSession({ uid: "uTx1" }).introSentCount, 5);
    assert.equal(ChatSessionManager.findSession({ uid: "uTx2" }).introSent, true);
    assert.equal(ChatSessionManager.findSession({ uid: "uTx2" }).introSentCount, 5);
  } finally {
    env.openChat = origOpenChat;
    stopRun();
  }
});

// ============================================================
// 【B+】薪资加密字体解码 + 顶薪硬封顶 + 右侧详情薪资隔离
// ============================================================

test("【B】BOSS 加密字体解码 + 岗位最高薪资封顶（salaryHardMax）严控 20-40K / 40-70K 不误投", () => {
  // BOSS 经典私用区码点：\uE031=0, \uE032=1, \uE033=2, \uE034=3, \uE035=4, \uE036=5, \uE037=6, \uE038=7, \uE039=8, \uE03A=9
  const enc40to70 = "\uE035\uE031-\uE038\uE031K"; // 40-70K
  const enc20to40 = "\uE033\uE031-\uE035\uE031K"; // 20-40K
  const enc10to15 = "\uE032\uE031-\uE032\uE036K·\uE032\uE035薪"; // 10-15K·14薪

  const dec40 = SalaryFontDecoder.decode(enc40to70);
  assert.equal(dec40.decoded, true);
  assert.equal(dec40.text, "40-70K");

  const parsed40 = parseSalaryDetail(enc40to70);
  assert.deepEqual(parsed40.range, { min: 40, max: 70 });
  assert.equal(parsed40.fontDecoded, true);

  const parsed10 = parseSalaryDetail(enc10to15);
  assert.deepEqual(parsed10.range, { min: 10, max: 15 });

  // 场景 1：期望 8~15K，顶薪封顶 20K
  state.salaryMin = 8;
  state.salaryMax = 15;
  state.salaryHardMax = 20;
  state.salaryExcludeFloorAtMax = true;
  state.salaryAllowUnparsed = true;
  try {
    assert.equal(evaluateSalary("10-18K").pass, true, "10-18K 落入期望且顶薪≤20K 放行");
    assert.equal(evaluateSalary(enc10to15).pass, true, "加密字体 10-15K·14薪 放行");
    assert.equal(evaluateSalary("12-30K").pass, false, "12-30K 顶薪超 20K 封顶拦截");
    assert.equal(evaluateSalary("12-30K").reason, "above_hard_max");
    assert.equal(evaluateSalary("14-40K").pass, false, "14-40K 顶薪超 20K 封顶拦截");
    assert.equal(evaluateSalary("20-40K").pass, false, "20-40K 坚决不投");
    assert.equal(evaluateSalary("40-70K").pass, false, "40-70K 坚决不投");
    assert.equal(evaluateSalary(enc20to40).pass, false, "加密字体 20-40K 坚决不投");
    assert.equal(evaluateSalary(enc40to70).pass, false, "加密字体 40-70K 坚决不投");

    // 场景 2：只设置「岗位最高不超过 20K」，不填期望上下限
    state.salaryMin = 0;
    state.salaryMax = 0;
    state.salaryHardMax = 20;
    assert.equal(evaluateSalary("10-20K").pass, true);
    assert.equal(evaluateSalary("15-25K").pass, false);
    assert.equal(evaluateSalary("15-25K").reason, "above_hard_max");
    assert.equal(evaluateSalary(enc40to70).pass, false);
  } finally {
    state.salaryMin = 0;
    state.salaryMax = 0;
    state.salaryHardMax = 0;
  }
});

test("【B】Core.getDetailSalaryInfo 精准读取右侧详情薪资，绝不误抓左侧第一张卡片的 .salary", () => {
  const doc = env.document;
  doc.body.textContent = "";

  // 左侧第 1 张卡片（低薪 10-15K）
  const ul = env._el("ul", { class: "job-list-box" }, doc.body);
  const card1 = env._el("li", { class: "job-card-box" }, ul);
  const s1 = env._el("span", { class: "salary" }, card1);
  s1.textContent = "10-15K";

  // 右侧当前选中详情面板（加密字体 40-70K）
  const detail = env._el("div", { class: "job-detail-box" }, doc.body);
  const detailHeader = env._el("div", { class: "job-detail-header" }, detail);
  const ds = env._el("span", { class: "salary" }, detailHeader);
  ds.textContent = "\uE035\uE031-\uE038\uE031K"; // 40-70K

  const cardInfo = Core.getCardSalaryInfo(card1);
  assert.equal(cardInfo.text, "10-15K");

  const detailInfo = Core.getDetailSalaryInfo();
  assert.equal(detailInfo.element, ds, "必须命中右侧详情节点，绝不能抓左侧卡片");
  assert.equal(Core.getSalary(), "40-70K", "Core.getSalary 必须解码并返回右侧真实 40-70K");

  state.salaryMin = 8;
  state.salaryMax = 15;
  state.salaryHardMax = 20;
  try {
    const evalRes = evaluateSalary(detailInfo.text, detailInfo.element);
    assert.equal(evalRes.pass, false, "详情 40-70K 必须被拦截");
  } finally {
    state.salaryMin = 0;
    state.salaryMax = 0;
    state.salaryHardMax = 0;
  }
});

// ============================================================
// 【T】左侧列表视觉打标 + 防预览回马枪 + 顶部最新消息抢占
// ============================================================

test("【T】左侧列表视觉打标（✅ 已发模板 / 🚫 已拒绝 / 👋 HR发起）且发完后绝不因自身预览变动回马枪重扫", async () => {
  resetWorld({
    chats: [
      {
        uid: "uM1",
        hrName: "打标HR甲",
        company: "甲司",
        jobTitle: "前端开发",
        messages: [{ side: "myself", text: "你好，对岗位感兴趣" }],
      },
      {
        uid: "uM2",
        hrName: "打标HR乙",
        company: "乙司",
        jobTitle: "后端开发",
        messages: [
          { side: "myself", text: "你好" },
          { side: "friend", text: "不好意思，不太合适" },
        ],
      },
      {
        uid: "uM3",
        hrName: "打标HR丙",
        company: "丙司",
        jobTitle: "测试开发",
        messages: [{ side: "friend", text: "您好，我们这边招测试" }],
      },
    ],
    activeUid: "uM1",
  });

  state.settings.chatSpeedMode = "fast";
  const rSess = ChatSessionManager.getOrCreate(baseInfo("uM2", "打标HR乙", "乙司", "后端开发"));
  ChatSessionManager.markRejected(rSess.key, "不太合适", "");
  const hSess = ChatSessionManager.getOrCreate(baseInfo("uM3", "打标HR丙", "丙司", "测试开发"));
  ChatSessionManager.markInitiator(hSess.key, "hr");

  const token = startRun();
  try {
    await Core.runNewOnlyCycle(token);
    assert.deepEqual(env.getSentTexts("uM1"), [G1, G2]);

    // 校验左侧列表 DOM 视觉标记徽章
    const li1 = env._liByUid.get("uM1");
    const li2 = env._liByUid.get("uM2");
    const li3 = env._liByUid.get("uM3");
    assert.equal(li1.getAttribute("data-bh-mark"), "intro");
    assert.ok(li1.querySelector(".bh-session-badge").textContent.includes("已发模板"));
    assert.equal(li2.getAttribute("data-bh-mark"), "rejected");
    assert.ok(li2.querySelector(".bh-session-badge").textContent.includes("已拒绝"));
    assert.equal(li3.getAttribute("data-bh-mark"), "hr_init");
    assert.ok(li3.querySelector(".bh-session-badge").textContent.includes("HR发起"));

    // 模拟 BOSS 异步把 uM1 左侧列表预览刷新成了我方刚发出的第 2 条模板 G2
    env.setLastMsg("uM1", G2);
    const clicksBefore = env.getClicks("uM1", "open_chat").length;

    // 下一轮仅新消息 & 轮询预过滤都不应再回点 uM1
    const uM1Item = Core.getChatListItems().find((i) => i.uid === "uM1");
    assert.equal(Core._shouldInspectInPoll(uM1Item).inspect, false, "自身发出模板引起的预览变化绝不触发回马枪");
    await Core.runNewOnlyCycle(token);
    assert.equal(env.getClicks("uM1", "open_chat").length, clicksBefore, "已发模板会话零回点");
  } finally {
    state.settings.chatSpeedMode = "balanced";
    stopRun();
  }
});

test("【T】仅新消息首轮不扫陈年老列表（限顶部 5 条）且顶部新消息到达立即抢占优先处理", async () => {
  const initialChats = Array.from({ length: 8 }, (_, idx) => ({
    uid: `uOld${idx + 1}`,
    hrName: `老会话${idx + 1}`,
    company: `老公司${idx + 1}`,
    jobTitle: "前端工程师",
    messages: [{ side: "myself", text: "你好" }],
  }));

  resetWorld({
    chats: initialChats,
    activeUid: "uOld1",
  });
  state.settings.chatSpeedMode = "fast";

  // 在处理完第 1 个激活会话后、准备处理第 2 个老会话之前，往列表顶部注入一个全新会话 uBrandNew
  let injectedNew = false;
  const origSwitch = Core.switchToChatItem.bind(Core);
  Core.switchToChatItem = async (item, tk) => {
    const ok = await origSwitch(item, tk);
    if (ok && !injectedNew && item.uid === "uOld2") {
      injectedNew = true;
      const newChat = {
        uid: "uBrandNew",
        hrName: "最新顶置HR",
        company: "新星科技",
        jobTitle: "全栈开发",
        messages: [{ side: "myself", text: "您好，我刚给您打招呼" }],
      };
      const all = [newChat, ...Array.from(env.chats.values())];
      env.chats.clear();
      for (const c of all) env.chats.set(c.uid, c);
      env.buildChatPage("uOld2");
    }
    return ok;
  };

  const token = startRun();
  try {
    // 第 1 轮：处理 uOld1 -> uOld2 时触发顶部新会话注入，应立刻抢占中断，不扫后面的 uOld3~uOld8！
    await Core.runNewOnlyCycle(token);
    assert.equal(injectedNew, true);
    assert.equal(env.getClicks("uOld6", "open_chat").length, 0, "第 6~8 条陈年老会话绝不应在首轮被点击");
    assert.equal(env.getClicks("uOld7", "open_chat").length, 0);
    assert.equal(env.getClicks("uOld8", "open_chat").length, 0);
    assert.equal(env.getSentTexts("uOld3").length, 0, "顶部新消息抢占后应立即停止继续扫老会话 uOld3");

    // 紧接着下一轮立即优先处理刚刚冒到顶部的 uBrandNew！
    await Core.runNewOnlyCycle(token);
    assert.deepEqual(env.getSentTexts("uBrandNew"), [G1, G2], "顶部最新消息第一时间被优先补发模板");
    assert.equal(ChatSessionManager.findSession({ uid: "uBrandNew" }).introSent, true);
  } finally {
    Core.switchToChatItem = origSwitch;
    state.settings.chatSpeedMode = "balanced";
    stopRun();
  }
});

// ============================================================
// 【U】分级防重投：同公司多 HR / 同公司新开职位 / 上限保护 / 冷却期 / 卡片不误杀
// ============================================================

test("【U】精准防重（hr_job）：同公司 5 个不同 HR 招同一职位全放行独立存盘，第 6 个触发同公司上限防刷屏", () => {
  resetWorld();
  const hrs = ["张先生", "李女士", "王经理", "赵主管", "钱总"];

  for (let i = 0; i < hrs.length; i++) {
    const check = DeliveredRecordManager.checkDuplicate({
      company: "星河科技",
      title: "前端开发工程师",
      hrName: hrs[i],
      mode: DEDUP_MODES.HR_JOB,
      companyLimit: 5,
      cooldownDays: 14,
      stage: "detail",
    });
    assert.equal(check.blocked, false, `第 ${i + 1} 个不同 HR (${hrs[i]}) 必须放行`);
    const added = DeliveredRecordManager.addRecord({
      title: "前端开发工程师",
      company: "星河科技",
      salary: "10-15K",
      hrName: hrs[i],
    });
    assert.equal(added, true, `不同 HR (${hrs[i]}) 应独立存盘，绝不互相覆盖`);
  }

  assert.equal(DeliveredRecordManager.getAll().length, 5, "5 个不同 HR 应保留 5 条独立记录");
  assert.equal(DeliveredRecordManager.countCompanyRecords("星河科技"), 5);

  // 同公司同职位再次遇到已投过的「张先生」（即使黏了“在线”或“·HR”后缀），必须精准拦截
  const sameHrCheck = DeliveredRecordManager.checkDuplicate({
    company: "星河科技",
    title: "前端开发工程师",
    hrName: "张先生·HR 刚刚活跃",
    mode: DEDUP_MODES.HR_JOB,
    companyLimit: 5,
    cooldownDays: 14,
    stage: "detail",
  });
  assert.equal(sameHrCheck.blocked, true);
  assert.equal(sameHrCheck.reason, "same_hr_job");

  // 第 6 个新 HR 在上限=5 时应被同公司上限拦住（防外包疯狂铺岗刷屏）
  const sixthHrBlocked = DeliveredRecordManager.checkDuplicate({
    company: "星河科技",
    title: "前端开发工程师",
    hrName: "孙女士",
    mode: DEDUP_MODES.HR_JOB,
    companyLimit: 5,
    cooldownDays: 14,
    stage: "detail",
  });
  assert.equal(sixthHrBlocked.blocked, true);
  assert.equal(sixthHrBlocked.reason, "company_limit_reached");

  // 把同公司上限设为 0（不限）时，第 6 个新 HR 立刻放行
  const sixthHrUnlimited = DeliveredRecordManager.checkDuplicate({
    company: "星河科技",
    title: "前端开发工程师",
    hrName: "孙女士",
    mode: DEDUP_MODES.HR_JOB,
    companyLimit: 0,
    cooldownDays: 14,
    stage: "detail",
  });
  assert.equal(sixthHrUnlimited.blocked, false);
});

test("【U】五种防重策略对比：同公司新开职位、同公司其他 HR、严格模式与关闭模式", () => {
  resetWorld();
  DeliveredRecordManager.addRecord({
    title: "前端开发工程师",
    company: "云翼网络",
    salary: "10-15K",
    hrName: "陈先生",
  });

  // 场景1：同公司新开职位（即便还是同一个 HR 陈先生）
  const newJob = { company: "云翼网络", title: "全栈开发工程师", hrName: "陈先生" };
  assert.equal(
    DeliveredRecordManager.checkDuplicate({ ...newJob, mode: DEDUP_MODES.HR_JOB }).blocked,
    false,
    "hr_job：同公司新开职位必须放行"
  );
  assert.equal(
    DeliveredRecordManager.checkDuplicate({ ...newJob, mode: DEDUP_MODES.COMPANY_JOB }).blocked,
    false,
    "company_job：同公司新开职位必须放行"
  );
  assert.equal(
    DeliveredRecordManager.checkDuplicate({ ...newJob, mode: DEDUP_MODES.COMPANY_HR }).reason,
    "same_company_hr",
    "company_hr：同一 HR 只投 1 次"
  );
  assert.equal(
    DeliveredRecordManager.checkDuplicate({ ...newJob, mode: DEDUP_MODES.COMPANY }).reason,
    "same_company",
    "company：同公司任意职位均拦截"
  );
  assert.equal(
    DeliveredRecordManager.checkDuplicate({ ...newJob, mode: DEDUP_MODES.OFF }).blocked,
    false,
    "off：关闭本地查重全部放行"
  );

  // 场景2：同公司同职位，但换了另一个 HR「周女士」
  const otherHr = { company: "云翼网络", title: "前端开发工程师", hrName: "周女士" };
  assert.equal(
    DeliveredRecordManager.checkDuplicate({ ...otherHr, mode: DEDUP_MODES.HR_JOB }).blocked,
    false,
    "hr_job：同公司不同 HR 招同职位必须放行"
  );
  assert.equal(
    DeliveredRecordManager.checkDuplicate({ ...otherHr, mode: DEDUP_MODES.COMPANY_HR }).blocked,
    false,
    "company_hr：同公司不同 HR 招同职位必须放行"
  );
  assert.equal(
    DeliveredRecordManager.checkDuplicate({ ...otherHr, mode: DEDUP_MODES.COMPANY_JOB }).reason,
    "same_company_job",
    "company_job：同公司同职位只投 1 个 HR"
  );
});

test("【U】冷却天数自动解锁 + 卡片阶段缺 HR 名绝不误杀 + StatePersistence 持久化（含 0 值）", () => {
  resetWorld();
  const baseNow = Date.now();
  const sixteenDaysAgo = baseNow - 16 * 24 * 60 * 60 * 1000;
  StorageManager.setItem(CONFIG.STORAGE_KEYS.DELIVERED_RECORDS, [
    {
      key: "前端开发|远景科技|10-15k|林女士",
      title: "前端开发",
      company: "远景科技",
      salary: "10-15K",
      hrName: "林女士",
      firstAppliedAt: sixteenDaysAgo,
      lastAppliedAt: sixteenDaysAgo,
    },
  ]);

  // 14 天冷却期：16 天前的旧记录自动解锁放行
  assert.equal(
    DeliveredRecordManager.checkDuplicate({
      company: "远景科技",
      title: "前端开发",
      hrName: "林女士",
      mode: DEDUP_MODES.HR_JOB,
      cooldownDays: 14,
      now: baseNow,
    }).blocked,
    false,
    "超过冷却天数应自动解锁可重投"
  );

  // 冷却天数=0（永久记住）：16 天前的记录仍精准拦截
  assert.equal(
    DeliveredRecordManager.checkDuplicate({
      company: "远景科技",
      title: "前端开发",
      hrName: "林女士",
      mode: DEDUP_MODES.HR_JOB,
      cooldownDays: 0,
      now: baseNow,
    }).blocked,
    true,
    "冷却天数=0 时永久拦截"
  );

  // 卡片阶段没有 HR 名：即使 0 冷却，在 hr_job/company_hr 模式下绝不提前误杀，留到详情页判
  assert.equal(
    DeliveredRecordManager.checkDuplicate({
      company: "远景科技",
      title: "前端开发",
      hrName: "",
      mode: DEDUP_MODES.HR_JOB,
      cooldownDays: 0,
      stage: "card",
      now: baseNow,
    }).blocked,
    false,
    "卡片阶段无 HR 名时绝不误杀同公司其他 HR"
  );

  // StatePersistence 持久化往返（特别校验 0 值不被覆盖成默认 5/14）
  state.settings.dedupMode = DEDUP_MODES.COMPANY_HR;
  state.settings.dedupCompanyMaxCount = 0;
  state.settings.dedupCooldownDays = 0;
  StatePersistence.saveState();
  state.settings.dedupMode = DEDUP_MODES.COMPANY;
  state.settings.dedupCompanyMaxCount = 9;
  state.settings.dedupCooldownDays = 30;
  StatePersistence.loadState();
  assert.equal(state.settings.dedupMode, DEDUP_MODES.COMPANY_HR);
  assert.equal(state.settings.dedupCompanyMaxCount, 0);
  assert.equal(state.settings.dedupCooldownDays, 0);
  assert.equal(normalizeDedupMode("unknown_val"), DEDUP_MODES.HR_JOB);
});

test("【U】端到端列表页 processJobList：同公司 2 个不同 HR 招同职位（卡片无 HR 名）全投递，再遇同 HR 精准跳过", async () => {
  resetWorld();
  const doc = env.document;
  doc.body.textContent = "";

  const origInterval = CONFIG.OPERATION_INTERVAL;
  const origRandom = state.settings.randomDelayEnabled;
  const origHandleModal = Core.handleGreetingModal.bind(Core);
  CONFIG.OPERATION_INTERVAL = 5;
  state.settings.randomDelayEnabled = false;
  state.settings.dedupMode = DEDUP_MODES.HR_JOB;
  state.settings.dedupCompanyMaxCount = 5;
  state.settings.dedupCooldownDays = 14;
  state.settings.recruiterActivityStatus = ["不限"];
  state.includeKeywords = ["前端"];
  state.excludeKeywords = [];
  state.locationKeywords = [];
  state.salaryMin = 0;
  state.salaryMax = 0;
  state.salaryHardMax = 0;
  state.jobList = [];
  state.currentIndex = 0;

  // 预先记录已投过「未来科技 · 前端工程师 · HR 张三」
  DeliveredRecordManager.addRecord({
    title: "前端工程师",
    company: "未来科技",
    salary: "10-15K",
    hrName: "张三",
  });

  // 构造右侧详情区（点击卡片时切换详情里的 HR 姓名与按钮）
  const detailBox = env._el("div", { class: "job-detail-box" }, doc.body);
  const detailHeader = env._el("div", { class: "job-detail-header" }, detailBox);
  const detailTitleEl = env._el("span", { class: "job-name" }, detailHeader);
  const detailSalaryEl = env._el("span", { class: "salary" }, detailHeader);
  const bossInfo = env._el("div", { class: "job-boss-info" }, detailBox);
  const bossNameEl = env._el("h2", { class: "name" }, bossInfo);
  const bossAttrEl = env._el("div", { class: "boss-info-attr" }, bossInfo);
  const chatBtn = env._el("a", { class: "op-btn-chat" }, detailBox);
  chatBtn.textContent = "立即沟通";

  const clickedHrs = [];
  let activeHrForBtn = "";
  chatBtn.addEventListener("click", () => {
    clickedHrs.push(activeHrForBtn);
  });

  // 构造左侧 3 张同公司同职位卡片（刻意不放卡片 HR 名，模拟真实卡片无 HR 名场景）
  const ul = env._el("ul", { class: "job-list-box" }, doc.body);
  const mockJobs = [
    { title: "前端工程师", company: "未来科技", salary: "10-15K", hr: "张三", activeTag: "在线" }, // 已投过同 HR 同职位 -> 详情精准拦截
    { title: "前端工程师", company: "未来科技", salary: "10-15K", hr: "李四", activeTag: "刚刚活跃" }, // 同公司不同 HR -> 放行投递
    { title: "前端工程师", company: "未来科技", salary: "10-15K", hr: "王五", activeTag: "今日活跃" }, // 同公司第3个 HR -> 放行投递
  ];

  for (const job of mockJobs) {
    const li = env._el("li", { class: "job-card-box" }, ul);
    const jn = env._el("span", { class: "job-name" }, li);
    jn.textContent = job.title;
    const cn = env._el("span", { class: "company-name" }, li);
    cn.textContent = job.company;
    const sal = env._el("span", { class: "salary" }, li);
    sal.textContent = job.salary;
    li.addEventListener("click", () => {
      activeHrForBtn = job.hr;
      detailTitleEl.textContent = job.title;
      detailSalaryEl.textContent = job.salary;
      // 模拟 BOSS 真实 DOM：.name 里混着内嵌 <span class="boss-online-tag">在线</span>
      bossNameEl.textContent = "";
      bossNameEl.appendChild(doc.createTextNode(job.hr));
      const tag = env._el("span", { class: "boss-online-tag" }, bossNameEl);
      tag.textContent = job.activeTag;
      bossAttrEl.textContent = `${job.company} · HR`;
      chatBtn.textContent = "立即沟通";
    });
  }

  Core.handleGreetingModal = async () => true;
  const token = startRun();
  try {
    await Core.processJobList(token); // 扫描 + 处理第 1 张（张三 -> 拦截）
    await Core.processJobList(token); // 处理第 2 张（李四 -> 投递）
    await Core.processJobList(token); // 处理第 3 张（王五 -> 投递）

    assert.deepEqual(
      clickedHrs,
      ["李四", "王五"],
      "同公司同职位已投过的张三被精准拦截，李四与王五均顺利投递！"
    );
    assert.equal(DeliveredRecordManager.getAll().length, 3, "张三/李四/王五共落盘 3 条独立记录");
    assert.deepEqual(
      DeliveredRecordManager.getAll().map((r) => r.hrName).sort(),
      ["张三", "李四", "王五"],
      "详情提取 HR 名必须剔除内嵌的在线/活跃标签，保持纯净姓名"
    );
  } finally {
    Core.handleGreetingModal = origHandleModal;
    CONFIG.OPERATION_INTERVAL = origInterval;
    state.settings.randomDelayEnabled = origRandom;
    state.includeKeywords = [];
    state.jobList = [];
    state.currentIndex = 0;
    stopRun();
  }
});

test("【U】同一 HR 重新发布同名新职位（新 jobId）：即使冷却期设 0 永久也直接放行，老 jobId 依然拦截", () => {
  resetWorld();
  // 先投过该 HR 的老帖子 job_OLD_001
  const r1 = DeliveredRecordManager.addRecord({
    title: "前端开发工程师",
    company: "星图科技",
    salary: "10-15K",
    hrName: "周先生",
    jobId: "job_OLD_001",
  });
  assert.equal(r1, true);

  // 再次刷到同一个老帖子 job_OLD_001 -> 拦截
  const sameJob = DeliveredRecordManager.checkDuplicate({
    company: "星图科技",
    title: "前端开发工程师",
    hrName: "周先生",
    jobId: "job_OLD_001",
    mode: DEDUP_MODES.HR_JOB,
    cooldownDays: 0,
  });
  assert.equal(sameJob.blocked, true);
  assert.equal(sameJob.reason, "same_hr_job");

  // 该 HR 下架旧岗后新开了同名职位 job_NEW_002 -> 哪怕冷却期=0（永久），也必须放行！
  const newJob = DeliveredRecordManager.checkDuplicate({
    company: "星图科技",
    title: "前端开发工程师",
    hrName: "周先生",
    jobId: "job_NEW_002",
    mode: DEDUP_MODES.HR_JOB,
    cooldownDays: 0,
  });
  assert.equal(newJob.blocked, false, "不同 jobId 代表 HR 新开职位，必须放行投递");

  // 落盘新职位记录，不覆盖旧记录
  const r2 = DeliveredRecordManager.addRecord({
    title: "前端开发工程师",
    company: "星图科技",
    salary: "10-15K",
    hrName: "周先生",
    jobId: "job_NEW_002",
  });
  assert.equal(r2, true);
  assert.equal(DeliveredRecordManager.getAll().length, 2);

  // 验证卡片链接提取 jobId
  const card = env._el("li", { class: "job-card-box" }, env.document.body);
  const link = env._el("a", { class: "job-name", href: "/job_detail/abc987xyz.html?lid=123" }, card);
  link.textContent = "前端开发工程师";
  const comp = env._el("span", { class: "company-name" }, card);
  comp.textContent = "星图科技";
  assert.equal(Core.getCardJobMeta(card).jobId, "abc987xyz");
});

test("【U】聊天页：几个月前投过同 HR 已发/已拒（uid 旧），新开同名职位生成新 uid 绝不误继承旧状态", async () => {
  resetWorld({
    chats: [
      {
        uid: "u_NEW_JOB",
        hrName: "周先生",
        company: "星图科技",
        jobTitle: "前端开发工程师",
        messages: [{ side: "myself", text: "您好，看到贵司新开的岗位很感兴趣" }],
      },
    ],
    activeUid: "u_NEW_JOB",
  });

  // 模拟几个月前旧会话 u_OLD_JOB 已发模板且被标记拒绝
  const oldSess = ChatSessionManager.getOrCreate({
    uid: "u_OLD_JOB",
    hrName: "周先生",
    company: "星图科技",
    jobTitle: "前端开发工程师",
  });
  ChatSessionManager.markIntroSent(oldSess.key, 2);
  ChatSessionManager.markRejected(oldSess.key, "职位已关闭", "");

  // 新会话 u_NEW_JOB 绝不能误命中 u_OLD_JOB！
  assert.equal(
    ChatSessionManager.findSession({
      uid: "u_NEW_JOB",
      hrName: "周先生",
      company: "星图科技",
      jobTitle: "前端开发工程师",
    }),
    null,
    "新 uid 会话不得误认领已绑定旧 uid 的历史记录"
  );

  const token = startRun();
  try {
    const res = await HRInteractionManager.processConversation({
      uid: "u_NEW_JOB",
      hrName: "周先生",
      company: "星图科技",
      jobTitle: "前端开发工程师",
    });
    assert.equal(res.action, "sent_intro", "新开职位会话必须正常补发自我介绍");
    assert.deepEqual(env.getSentTexts("u_NEW_JOB"), [G1, G2]);
  } finally {
    stopRun();
  }
});

test("【U】聊天页：BOSS 复用同一老窗口并插「沟通新职位」分割线时自动解锁新一轮自我介绍且不重发", async () => {
  resetWorld({
    chats: [
      {
        uid: "u_REUSED_WIN",
        hrName: "林总",
        company: "蓝鲸科技",
        jobTitle: "前端开发工程师",
        messages: [
          { side: "myself", text: "几个月前的打招呼" },
          { side: "myself", text: G1 },
          { side: "myself", text: G2 },
          { side: "system", text: "该职位已关闭" },
          // 几个月后重新投递该 HR 新开的同名职位，BOSS 在同一窗口追加系统分割线 + 新打招呼
          { side: "system", text: "您正在与该Boss沟通新职位：前端开发工程师" },
          { side: "myself", text: "您好，对贵司新开的这个岗位很感兴趣" },
        ],
      },
    ],
    activeUid: "u_REUSED_WIN",
  });

  // 模拟几个月前该窗口已经被标了已发模板 + 已拒绝（旧职位关闭）
  const oldSess = ChatSessionManager.getOrCreate({
    uid: "u_REUSED_WIN",
    hrName: "林总",
    company: "蓝鲸科技",
    jobTitle: "前端开发工程师",
  });
  ChatSessionManager.markIntroSent(oldSess.key, 2);
  ChatSessionManager.markRejected(oldSess.key, "系统提示：职位已关闭", "");

  const token = startRun();
  try {
    const res1 = await HRInteractionManager.processConversation({
      uid: "u_REUSED_WIN",
      hrName: "林总",
      company: "蓝鲸科技",
      jobTitle: "前端开发工程师",
    });
    assert.equal(res1.action, "sent_intro", "检测到沟通新职位分割线后，必须解锁并补发新一轮自我介绍");
    assert.deepEqual(env.getSentTexts("u_REUSED_WIN"), [G1, G2]);

    // 紧接着第二次扫描：新职位这一轮已经发完，绝不重复发送！
    const res2 = await HRInteractionManager.processConversation({
      uid: "u_REUSED_WIN",
      hrName: "林总",
      company: "蓝鲸科技",
      jobTitle: "前端开发工程师",
    });
    assert.equal(res2.action, "noop", "新职位自我介绍发完后，二次扫描绝不重发");
    assert.equal(env.getSentTexts("u_REUSED_WIN").length, 2);
  } finally {
    stopRun();
  }
});
