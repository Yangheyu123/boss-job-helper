// ==UserScript==
// @name         BOSS海投助手 · 个人版
// @namespace    https://github.com/Yangheyu123/boss-job-helper
// @version      2.1.3
// @description  BOSS直聘个人定制海投工具：一线优先多选城市、薪资字体自动解码与顶薪封顶过滤、精准分级防重投（支持同公司多HR/新开职位）、防风控与强事务智能聊天状态机
// @author       BOSS海投助手 · 个人版
// @match        https://www.zhipin.com/web/*
// @match        https://www.zhipin.com/*
// @grant        GM_xmlhttpRequest
// @run-at       document-idle
// @connect      zhipin.com
// @connect      spark-api-open.xf-yun.com
// @connect      jasun.xyz
// @connect      *
// WebDAV 同步：上方 * 允许任意域名，如需收紧安全性可改为指定 WebDAV 域名
// @noframes
// @require      https://cdnjs.cloudflare.com/ajax/libs/crypto-js/4.1.1/crypto-js.min.js
// ==/UserScript==

(function () {
  "use strict";

  /**
   * @typedef {Object} HRInteraction
   * @property {string} hrKey - HR唯一标识
   * @property {boolean} hasGreeted - 是否已打招呼
   * @property {boolean} hasSentResume - 是否已发送简历
   * @property {boolean} hasSentImageResume - 是否已发送图片简历
   */

  /**
   * @typedef {Object} JobInfo
   * @property {string} jobId - 职位ID
   * @property {string} title - 职位标题
   * @property {string} company - 公司名称
   * @property {string} salary - 薪资范围
   * @property {string} location - 工作地点
   * @property {string} hrKey - HR标识
   */

  /**
   * @typedef {Object} GreetingItem
   * @property {string} id - 问候语ID
   * @property {string} content - 问候语内容
   */

  /**
   * @typedef {Object} ImageResume
   * @property {string} id - 图片简历ID
   * @property {string} name - 图片简历名称
   * @property {string} data - Base64编码的图片数据
   */

  /**
   * @typedef {Object} ErrorInfo
   * @property {string} message - 错误消息
   * @property {string} stack - 错误堆栈
   * @property {string} context - 错误上下文
   * @property {string} timestamp - 时间戳
   */

  const CONFIG = {
    BASIC_INTERVAL: 1000,
    OPERATION_INTERVAL: 1200,

    DELAYS: {
      SHORT: 30,
      MEDIUM_SHORT: 200,
    },
    MINI_ICON_SIZE: 40,
    STORAGE_KEYS: {
      PROCESSED_HRS: "processedHRs",
      SENT_GREETINGS_HRS: "sentGreetingsHRs",
      SENT_RESUME_HRS: "sentResumeHRs",
      SENT_IMAGE_RESUME_HRS: "sentImageResumeHRs",
      AI_REPLY_COUNT: "aiReplyCount",
      LAST_AI_DATE: "lastAiDate",
      DELIVERED_RECORDS: "deliveredRecords",
      PENDING_JOB_CONTEXT: "pendingJobContext",
      DAILY_APPLY_COUNT: "dailyApplyCount",
      DAILY_APPLY_DATE: "dailyApplyDate",
      CHAT_SESSIONS: "bossHelperChatSessions",
    },
    CITY_PRESETS: {
      TIER1: ["北京", "上海", "广州", "深圳"],
      NEW_TIER1: [
        "杭州",
        "成都",
        "南京",
        "武汉",
        "苏州",
        "西安",
        "重庆",
        "天津",
        "长沙",
        "郑州",
        "东莞",
        "青岛",
        "合肥",
        "佛山",
        "宁波",
        "昆明",
      ],
      OTHER_HOT: [
        "厦门",
        "无锡",
        "福州",
        "济南",
        "大连",
        "沈阳",
        "珠海",
        "中山",
        "南宁",
        "南昌",
        "长春",
        "哈尔滨",
        "石家庄",
        "太原",
        "贵阳",
        "海口",
      ],
    },
    // 列表页暂存职位上下文（含JD）的最大时效，超时视为过期不使用
    PENDING_JOB_CONTEXT_TTL_MS: 10 * 60 * 1000,
    STORAGE_LIMITS: {
      PROCESSED_HRS: 2000,
      SENT_GREETINGS_HRS: 2000,
      SENT_RESUME_HRS: 2000,
      SENT_IMAGE_RESUME_HRS: 2000,
      DELIVERED_RECORDS: 2000,
      CHAT_SESSIONS: 3000,
    },

    CHAT: {
      MAX_POLL_ITEMS: 60,
      NEW_ONLY_TOP_WINDOW: 30,
      POLL_COOLDOWN_MS: 30000,
      POLL_ROUND_PAUSE_MS: 4000,
      NEW_ONLY_SCAN_INTERVAL_MS: 900,
      MESSAGE_DEBOUNCE_MS: 500,
      SWITCH_CHAT_TIMEOUT_MS: 3500,
      EMPTY_CHAT_RETRY_MAX: 2,
      EMPTY_CHAT_RETRY_COOLDOWN_MS: 2500,
      SPEED_PROFILES: {
        fast: {
          label: "极速",
          clickStepMs: 8,
          switchPollStepMs: 50,
          switchSettleMs: 180,
          inputPreSendMs: 25,
          sendVerifyStepMs: 30,
          sendVerifyClearMs: 900,
          betweenGreetingsMs: 60,
          txCommitSettleMs: 120,
          afterActionMs: 180,
          afterSkipMs: 120,
          newOnlyScanMs: 650,
          pollScrollWaitMs: 450,
          pollRoundPauseMs: 3000,
        },
        balanced: {
          label: "均衡（推荐）",
          clickStepMs: 12,
          switchPollStepMs: 70,
          switchSettleMs: 260,
          inputPreSendMs: 45,
          sendVerifyStepMs: 45,
          sendVerifyClearMs: 1100,
          betweenGreetingsMs: 180,
          txCommitSettleMs: 180,
          afterActionMs: 320,
          afterSkipMs: 200,
          newOnlyScanMs: 900,
          pollScrollWaitMs: 600,
          pollRoundPauseMs: 4000,
        },
        safe: {
          label: "防风控",
          clickStepMs: 25,
          switchPollStepMs: 100,
          switchSettleMs: 400,
          inputPreSendMs: 120,
          sendVerifyStepMs: 90,
          sendVerifyClearMs: 1400,
          betweenGreetingsMs: 650,
          txCommitSettleMs: 350,
          afterActionMs: 750,
          afterSkipMs: 380,
          newOnlyScanMs: 1500,
          pollScrollWaitMs: 800,
          pollRoundPauseMs: 6000,
        },
      },
    },

    API: {
      TIMEOUT: 10000,
      BASE_URL: 'https://jasun.xyz/api',
      RETRY_COUNT: 3,
      RETRY_DELAY: 1000
    },

    WEBDAV: {
      TIMEOUT: 15000,
      DEFAULT_PATH: "/boss-helper/delivered.json",
      // CryptoJS 对称加密密钥（仅防止密码在 localStorage 中一眼可见）
      PASSPHRASE: "boss-helper-webdav-2026",
    },

    UI: {
      MINI_ICON_SIZE: 40,
      ANIMATION_DURATION: 300,
      DEBOUNCE_DELAY: 300
    },

    PERFORMANCE: {
      DOM_CACHE_MAX_AGE: 5000,
      BATCH_SIZE: 10,
      CONCURRENT_LIMIT: 3
    }
  };

  const getStoredJSON = (key, defaultValue) => {
    try {
      const val = localStorage.getItem(key);
      return val ? JSON.parse(val) : defaultValue;
    } catch (e) {
      console.error(`Error parsing ${key}:`, e);
      return defaultValue;
    }
  };

  // ---- WebDAV 密码对称加密辅助（依赖已 @require 的 CryptoJS）----
  const _encryptWebdavPassword = (plain) => {
    if (!plain) return "";
    try {
      return CryptoJS.AES.encrypt(
        plain,
        CONFIG.WEBDAV.PASSPHRASE
      ).toString();
    } catch (e) {
      console.error("加密 WebDAV 密码失败:", e);
      return "";
    }
  };

  const _decryptWebdavPassword = (cipher) => {
    if (!cipher) return "";
    try {
      const bytes = CryptoJS.AES.decrypt(cipher, CONFIG.WEBDAV.PASSPHRASE);
      return bytes.toString(CryptoJS.enc.Utf8) || "";
    } catch (e) {
      console.error("解密 WebDAV 密码失败:", e);
      return "";
    }
  };

  const DEDUP_MODES = {
    HR_JOB: "hr_job",
    COMPANY_HR: "company_hr",
    COMPANY_JOB: "company_job",
    COMPANY: "company",
    OFF: "off",
  };

  function normalizeDedupMode(mode) {
    const valid = Object.values(DEDUP_MODES);
    return valid.includes(mode) ? mode : DEDUP_MODES.HR_JOB;
  }

  function _resolveInitialDedupMode() {
    const stored = localStorage.getItem("dedupMode");
    if (stored) return normalizeDedupMode(stored);
    if (localStorage.getItem("skipDelivered") === "false") {
      return DEDUP_MODES.OFF;
    }
    return DEDUP_MODES.HR_JOB;
  }

  function _parseStoredNonNegInt(key, defaultValue) {
    const raw = localStorage.getItem(key);
    if (raw === null || raw === "") return defaultValue;
    const parsed = parseInt(raw, 10);
    if (Number.isNaN(parsed) || parsed < 0) return defaultValue;
    return parsed;
  }

  const state = {
    isRunning: false,
    currentIndex: 0,

    includeKeywords: [],
    excludeKeywords: [],
    locationKeywords: [],
    // 期望薪资区间（K/月），0=不限
    // 规则：岗位薪资触及期望下限(max >= salaryMin)，启用「排除底薪≥上限」时要求底薪 < salaryMax（固定薪资=salaryMax除外），且启用「岗位最高不超过」时要求顶薪 <= salaryHardMax
    salaryMin: 0,
    salaryMax: 0,
    salaryHardMax: 0,
    salaryExcludeFloorAtMax: getStoredJSON("salaryExcludeFloorAtMax", true),
    salaryAllowUnparsed: getStoredJSON("salaryAllowUnparsed", true),
    includeKeywordMatchMode:
      localStorage.getItem("includeKeywordMatchMode") || "any",
    locationKeywordMatchMode:
      localStorage.getItem("locationKeywordMatchMode") || "any",

    jobList: [],

    stats: {
      dailyApplyCount: parseInt(
        localStorage.getItem("dailyApplyCount") || "0",
        10
      ) || 0,
      dailyApplyDate: localStorage.getItem("dailyApplyDate") || "",
      sessionAppliedCount: 0,
      sessionTotalMatched: 0,
    },

    chatStats: {
      introSentCount: 0,
      resumeSentCount: 0,
      rejectedSkippedCount: 0,
      pollRound: 0,
      currentAction: "待命",
    },

    ui: {
      isMinimized: false,
      theme: localStorage.getItem("theme") || "light",
      activePanelTab: "log",
    },

    hrInteractions: {
      processedHRs: new Set(getStoredJSON("processedHRs", [])),
      sentGreetingsHRs: new Set(getStoredJSON("sentGreetingsHRs", [])),
      sentResumeHRs: new Set(getStoredJSON("sentResumeHRs", [])),
      sentImageResumeHRs: new Set(getStoredJSON("sentImageResumeHRs", [])),
    },

    // 已投递公司记录（数组，每条含 key/title/company/salary/location/hrName/firstAppliedAt/lastAppliedAt）
    deliveredRecords: getStoredJSON("deliveredRecords", []),

    // WebDAV 同步配置（密码以 CryptoJS 加密形式存储于 localStorage）
    webdav: {
      url: localStorage.getItem("webdavUrl") || "",
      path: localStorage.getItem("webdavPath") || CONFIG.WEBDAV.DEFAULT_PATH,
      username: localStorage.getItem("webdavUsername") || "",
      password: _decryptWebdavPassword(
        localStorage.getItem("webdavPasswordEnc") || ""
      ),
    },

    ai: {
      replyCount: getStoredJSON("aiReplyCount", 0),
      lastAiDate: localStorage.getItem("lastAiDate") || "",
      useAiReply: true,
    },

    settings: {
      useAutoSendResume: getStoredJSON("useAutoSendResume", false),
      autoSendIntro: getStoredJSON("autoSendIntro", true),
      onlyFollowUpUserInitiated: getStoredJSON("onlyFollowUpUserInitiated", true),
      autoSendResumeOnRequest: getStoredJSON("autoSendResumeOnRequest", true),
      autoSkipRejected: getStoredJSON("autoSkipRejected", true),
      autoAgreeExchangeContact: getStoredJSON("autoAgreeExchangeContact", false),
      chatSpeedMode: localStorage.getItem("chatSpeedMode") || "balanced",
      chatPollMaxDepth: Math.max(
        5,
        parseInt(localStorage.getItem("chatPollMaxDepth") || "60", 10) || 60
      ),
      actionDelays: {
        click: parseInt(localStorage.getItem("clickDelay") || "130"),
      },
      ai: {
        role:
          localStorage.getItem("aiRole") ||
          "你是求职的应届生正在面对HR，回复需满足：20字内，编造专业对口/实习经验/证书任一岗位优势；被问个人信息或岗位条件，直接配合提供合理数据；全程积极真诚无拒绝言辞。",
      },
      autoReply: getStoredJSON("autoReply", false),
      aiGreetingEnabled: getStoredJSON("aiGreetingEnabled", true),
      dedupMode: _resolveInitialDedupMode(),
      dedupCompanyMaxCount: _parseStoredNonNegInt("dedupCompanyMaxCount", 5),
      dedupCooldownDays: _parseStoredNonNegInt("dedupCooldownDays", 14),
      skipDelivered: _resolveInitialDedupMode() !== DEDUP_MODES.OFF,
      useAutoSendImageResume: getStoredJSON("useAutoSendImageResume", false),
      imageResumeData: localStorage.getItem("imageResumeData") || null,
      communicationMode:
        localStorage.getItem("communicationMode") || "new-only",
      communicationIncludeKeywords:
        localStorage.getItem("communicationIncludeKeywords") || "",
      communicationKeywordMatchMode:
        localStorage.getItem("communicationKeywordMatchMode") || "any",
      dailyApplyLimit: Math.max(
        0,
        parseInt(localStorage.getItem("dailyApplyLimit") || "100", 10) || 0
      ),
      randomDelayEnabled: getStoredJSON("randomDelayEnabled", true),
      recruiterActivityStatus: getStoredJSON(
        "recruiterActivityStatus",
        ["不限"]
      ),
      excludeHeadhunters: getStoredJSON("excludeHeadhunters", false),
      imageResumes: getStoredJSON("imageResumes", []),
      greetingsList: getStoredJSON("greetingsList", [
        {
          id: "1",
          content:
            "您好！我对贵司该岗位非常感兴趣，方便进一步沟通吗？（请点击面板右上角 ⚙ 设置，修改为您自己的自我介绍）",
        },
      ]),
    },

    activation: {
      isActivated: true,
      activationCode: "",
      cardKey: "PERSONAL_EDITION",
      activatedAt: "",
    },

    comments: {
      currentCompanyName: "",
      commentsList: [],
      isLoading: false,
      isCommentMode: false,
    },
  };

  const elements = {
    panel: null,
    controlBtn: null,
    log: null,
    commentsView: null,
    logTabBtn: null,
    commentsTabBtn: null,
    statusBar: null,
    includeInput: null,
    excludeInput: null,
    citySelectorRoot: null,
    cityTagsContainer: null,
    salaryMinInput: null,
    salaryMaxInput: null,
    salaryHardMaxInput: null,
    salaryExcludeFloorCheckbox: null,
    salaryAllowUnparsedCheckbox: null,
    dedupModeSelector: null,
    dedupCompanyMaxInput: null,
    dedupCooldownDaysInput: null,
    includeMatchModeSelector: null,
    miniIcon: null,
  };

  const KEYWORD_MATCH_MODES = {
    ANY: "any",
    ALL: "all",
  };

  function normalizeKeywordMatchMode(mode) {
    return mode === KEYWORD_MATCH_MODES.ALL
      ? KEYWORD_MATCH_MODES.ALL
      : KEYWORD_MATCH_MODES.ANY;
  }

  function getKeywordMatchModeLabel(mode) {
    return normalizeKeywordMatchMode(mode) === KEYWORD_MATCH_MODES.ALL
      ? "全部包含"
      : "任一包含";
  }

  function parseKeywords(input) {
    if (Array.isArray(input)) {
      return input
        .map((keyword) => String(keyword).trim().toLowerCase())
        .filter(Boolean);
    }

    return String(input || "")
      .toLowerCase()
      .split(/[，,；;\n]/)
      .map((keyword) => keyword.trim())
      .filter(Boolean);
  }

  function matchKeywords(text, keywords, mode = KEYWORD_MATCH_MODES.ANY) {
    const normalizedKeywords = parseKeywords(keywords);
    if (normalizedKeywords.length === 0) {
      return true;
    }

    const normalizedText = String(text || "").toLowerCase();
    const matcher = (keyword) => normalizedText.includes(keyword);

    return normalizeKeywordMatchMode(mode) === KEYWORD_MATCH_MODES.ALL
      ? normalizedKeywords.every(matcher)
      : normalizedKeywords.some(matcher);
  }

  function getLocalDateStr(date = new Date()) {
    const y = date.getFullYear();
    const m = String(date.getMonth() + 1).padStart(2, "0");
    const d = String(date.getDate()).padStart(2, "0");
    return `${y}-${m}-${d}`;
  }

  function ensureDailyApplyCounterFresh() {
    const today = getLocalDateStr();
    if (state.stats.dailyApplyDate !== today) {
      state.stats.dailyApplyDate = today;
      state.stats.dailyApplyCount = 0;
      try {
        localStorage.setItem(CONFIG.STORAGE_KEYS.DAILY_APPLY_DATE, today);
        localStorage.setItem(CONFIG.STORAGE_KEYS.DAILY_APPLY_COUNT, "0");
      } catch (_) {}
    }
  }

  function incrementDailyApplyCounter() {
    ensureDailyApplyCounterFresh();
    state.stats.dailyApplyCount += 1;
    state.stats.sessionAppliedCount += 1;
    try {
      localStorage.setItem(
        CONFIG.STORAGE_KEYS.DAILY_APPLY_DATE,
        state.stats.dailyApplyDate
      );
      localStorage.setItem(
        CONFIG.STORAGE_KEYS.DAILY_APPLY_COUNT,
        String(state.stats.dailyApplyCount)
      );
    } catch (_) {}
    if (typeof UI !== "undefined" && typeof UI.updateStatusBar === "function") {
      UI.updateStatusBar();
    }
  }

  /**
   * BOSS 直聘薪资私用区字体解码器（三层递进策略）：
   * 1. Vue 组件明文属性直读（无 PUA 字符且含数字时直接采用）
   * 2. 浏览器离屏 Canvas 16×16 字形相似度矩阵解码（自动检测未加载豆腐块，抗动态乱序码点）
   * 3. BOSS 经典 PUA 码点表兜底（仅限定 \uE031~\uE03A -> 0~9，绝不对未知私用区字符瞎猜）
   */
  const SalaryFontDecoder = {
    CLASSIC_BASE: 0xe031,
    _stdTemplates: null,
    _fontMapCache: new Map(),

    hasPuaChars(text) {
      return /[\uE000-\uF8FF]/.test(String(text || ""));
    },

    _readPlainSalaryFromVue(element) {
      if (!element) return "";
      let cur = element;
      for (let depth = 0; depth < 6 && cur; depth++) {
        try {
          const candidates = [];
          const v2 = cur.__vue__;
          if (v2) {
            candidates.push(
              v2.salaryDesc,
              v2.salary,
              v2.jobInfo?.salaryDesc,
              v2.job?.salaryDesc,
              v2.data?.salaryDesc,
              v2.item?.salaryDesc,
              v2.$props?.data?.salaryDesc,
              v2.$props?.jobInfo?.salaryDesc
            );
          }
          const v3 = cur.__vueParentComponent;
          if (v3 && v3.props) {
            candidates.push(
              v3.props.salaryDesc,
              v3.props.data?.salaryDesc,
              v3.props.jobInfo?.salaryDesc,
              v3.props.item?.salaryDesc
            );
          }
          if (cur.dataset && cur.dataset.salary) {
            candidates.push(cur.dataset.salary);
          }
          for (const val of candidates) {
            if (typeof val === "string") {
              const s = val.trim();
              if (s && !this.hasPuaChars(s) && /\d|面议/.test(s)) {
                return s;
              }
            }
          }
        } catch (_) {}
        cur = cur.parentElement;
      }
      return "";
    },

    _renderGlyphVector(ch, fontFamily) {
      try {
        if (typeof document === "undefined" || typeof document.createElement !== "function") {
          return null;
        }
        const canvas = document.createElement("canvas");
        if (!canvas || typeof canvas.getContext !== "function") return null;
        const size = 48;
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext("2d", { willReadFrequently: true });
        if (!ctx) return null;

        ctx.clearRect(0, 0, size, size);
        ctx.fillStyle = "#000000";
        ctx.textBaseline = "middle";
        ctx.textAlign = "center";
        ctx.font = `32px ${fontFamily}`;
        ctx.fillText(ch, size / 2, size / 2);

        const img = ctx.getImageData(0, 0, size, size).data;
        let minX = size;
        let minY = size;
        let maxX = -1;
        let maxY = -1;
        for (let y = 0; y < size; y++) {
          for (let x = 0; x < size; x++) {
            const alpha = img[(y * size + x) * 4 + 3];
            if (alpha > 20) {
              if (x < minX) minX = x;
              if (x > maxX) maxX = x;
              if (y < minY) minY = y;
              if (y > maxY) maxY = y;
            }
          }
        }
        if (maxX < minX || maxY < minY) return null;

        const bw = maxX - minX + 1;
        const bh = maxY - minY + 1;
        const grid = 16;
        const vec = new Float32Array(grid * grid);
        for (let gy = 0; gy < grid; gy++) {
          const sy = minY + Math.min(bh - 1, Math.floor((gy * bh) / grid));
          for (let gx = 0; gx < grid; gx++) {
            const sx = minX + Math.min(bw - 1, Math.floor((gx * bw) / grid));
            vec[gy * grid + gx] = img[(sy * size + sx) * 4 + 3] / 255;
          }
        }
        return vec;
      } catch (_) {
        return null;
      }
    },

    _cosineSimilarity(a, b) {
      if (!a || !b || a.length !== b.length) return 0;
      let dot = 0;
      let na = 0;
      let nb = 0;
      for (let i = 0; i < a.length; i++) {
        dot += a[i] * b[i];
        na += a[i] * a[i];
        nb += b[i] * b[i];
      }
      if (na <= 0 || nb <= 0) return 0;
      return dot / (Math.sqrt(na) * Math.sqrt(nb));
    },

    _getStandardDigitTemplates() {
      if (this._stdTemplates) return this._stdTemplates;
      const templates = [];
      const stdFont = 'Arial, "PingFang SC", "Microsoft YaHei", sans-serif';
      for (let d = 0; d <= 9; d++) {
        const v = this._renderGlyphVector(String(d), stdFont);
        if (!v) return null;
        templates.push(v);
      }
      this._stdTemplates = templates;
      return templates;
    },

    _resolveCanvasFontMap(fontFamily, baseCode) {
      const cleanFont = String(fontFamily || "").trim();
      if (!cleanFont) return null;
      const cacheKey = `${cleanFont}|${baseCode}`;
      if (this._fontMapCache.has(cacheKey)) {
        return this._fontMapCache.get(cacheKey);
      }

      const stdTemplates = this._getStandardDigitTemplates();
      if (!stdTemplates) return null;

      const glyphs = [];
      for (let i = 0; i < 10; i++) {
        const v = this._renderGlyphVector(String.fromCharCode(baseCode + i), cleanFont);
        if (!v) {
          this._fontMapCache.set(cacheKey, null);
          return null;
        }
        glyphs.push(v);
      }

      // 豆腐块检测：若字体未加载，不同 PUA 字符会渲染为完全一致的缺失方框，立即放弃
      let identicalPairs = 0;
      for (let i = 0; i < 9; i++) {
        if (this._cosineSimilarity(glyphs[i], glyphs[i + 1]) > 0.995) {
          identicalPairs++;
        }
      }
      if (identicalPairs >= 3) {
        return null;
      }

      const sim = Array.from({ length: 10 }, (_, i) =>
        Array.from({ length: 10 }, (_, d) =>
          this._cosineSimilarity(glyphs[i], stdTemplates[d])
        )
      );

      // 优先检查顺序映射（0..9）的对角线均值
      let diagSum = 0;
      let diagMin = 1;
      for (let i = 0; i < 10; i++) {
        diagSum += sim[i][i];
        if (sim[i][i] < diagMin) diagMin = sim[i][i];
      }
      const diagAvg = diagSum / 10;

      // 贪心最大权双射匹配（兼容动态打乱码点）
      const pairs = [];
      for (let i = 0; i < 10; i++) {
        for (let d = 0; d < 10; d++) {
          pairs.push({ i, d, score: sim[i][d] });
        }
      }
      pairs.sort((a, b) => b.score - a.score);
      const usedRow = new Set();
      const usedCol = new Set();
      const greedyAssign = new Array(10).fill(-1);
      let greedySum = 0;
      let greedyMin = 1;
      for (const p of pairs) {
        if (usedRow.has(p.i) || usedCol.has(p.d)) continue;
        usedRow.add(p.i);
        usedCol.add(p.d);
        greedyAssign[p.i] = p.d;
        greedySum += p.score;
        if (p.score < greedyMin) greedyMin = p.score;
        if (usedRow.size === 10) break;
      }
      const greedyAvg = greedySum / 10;

      let chosen = null;
      if (diagAvg >= 0.72 && diagMin >= 0.58 && diagAvg >= greedyAvg - 0.03) {
        chosen = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9];
      } else if (usedRow.size === 10 && greedyAvg >= 0.72 && greedyMin >= 0.58) {
        chosen = greedyAssign;
      }

      if (!chosen) {
        this._fontMapCache.set(cacheKey, null);
        return null;
      }

      const map = new Map();
      for (let i = 0; i < 10; i++) {
        map.set(String.fromCharCode(baseCode + i), String(chosen[i]));
      }
      this._fontMapCache.set(cacheKey, map);
      return map;
    },

    /**
     * 解码可能含 BOSS 私有字体的薪资文本
     * @returns {{ text: string, decoded: boolean, method: string }}
     */
    decode(rawText, element = null) {
      const raw = String(rawText || "").trim();
      if (!raw || !this.hasPuaChars(raw)) {
        return { text: raw, decoded: false, method: "plain" };
      }

      // 第 1 层：Vue 组件实例明文数据
      if (element) {
        const vuePlain = this._readPlainSalaryFromVue(element);
        if (vuePlain) {
          return { text: vuePlain, decoded: true, method: "vue" };
        }
      }

      const puaCodes = [];
      for (const ch of raw) {
        const cp = ch.charCodeAt(0);
        if (cp >= 0xe000 && cp <= 0xf8ff) {
          puaCodes.push(cp);
        }
      }
      const allClassicBossPua =
        puaCodes.length > 0 &&
        puaCodes.every((cp) => cp >= this.CLASSIC_BASE && cp <= this.CLASSIC_BASE + 9);

      // 第 2 层：浏览器离屏 Canvas 实时字形比对（抗动态码点重排）
      if (element && allClassicBossPua) {
        try {
          const style = window.getComputedStyle(element);
          const fontFamily = style && style.fontFamily ? style.fontFamily : "";
          const fontMap = this._resolveCanvasFontMap(fontFamily, this.CLASSIC_BASE);
          if (fontMap) {
            const decoded = raw.replace(/[\uE000-\uF8FF]/g, (c) => fontMap.get(c) || c);
            if (!this.hasPuaChars(decoded)) {
              return { text: decoded, decoded: true, method: "canvas" };
            }
          }
        } catch (_) {}
      }

      // 第 3 层：BOSS 经典固定码点表（\uE031~\uE03A -> 0~9）
      if (allClassicBossPua) {
        const decoded = raw.replace(/[\uE031-\uE03A]/g, (c) =>
          String(c.charCodeAt(0) - this.CLASSIC_BASE)
        );
        if (!this.hasPuaChars(decoded) && /[0-9]/.test(decoded)) {
          return { text: decoded, decoded: true, method: "boss_pua_table" };
        }
      }

      return { text: raw, decoded: false, method: "failed" };
    },
  };

  /**
   * 详细解析 BOSS 直聘薪资文本（统一换算为 K/月）
   * 支持：8-12K、8~12K·14薪、1.2-2万、6-8千、6000-8000元/月、12-20万/年、单值 10K 等
   * 自动解码 BOSS 私有字体（\uE031~\uE03A 或 Canvas 动态字形），同时识别面议、日薪/时薪/周薪及未知字体反爬字符。
   * @returns {{ range: {min:number, max:number}|null, reason: string, decodedText?: string, fontDecoded?: boolean, decodeMethod?: string }}
   */
  function parseSalaryDetail(text, element = null) {
    const raw = String(text || "").trim();
    if (!raw) return { range: null, reason: "empty", decodedText: "" };

    const dec = SalaryFontDecoder.decode(raw, element);
    const workRaw = dec.text;
    if (/[\uE000-\uF8FF]/.test(workRaw)) {
      return {
        range: null,
        reason: "font_obfuscated",
        decodedText: workRaw,
        fontDecoded: false,
        decodeMethod: dec.method,
      };
    }

    const t = workRaw.replace(/\s+/g, "");
    if (/面议|薪资面议/.test(t)) {
      return { range: null, reason: "negotiable", decodedText: workRaw, fontDecoded: dec.decoded };
    }
    if (/元\/天|元\/日|\/天|\/日|日结/.test(t)) {
      return { range: null, reason: "daily", decodedText: workRaw, fontDecoded: dec.decoded };
    }
    if (/元\/时|\/小时|时薪/.test(t)) {
      return { range: null, reason: "hourly", decodedText: workRaw, fontDecoded: dec.decoded };
    }
    if (/元\/周|\/周/.test(t)) {
      return { range: null, reason: "weekly", decodedText: workRaw, fontDecoded: dec.decoded };
    }

    const num = "([0-9]+(?:\\.[0-9]+)?)";
    const sep = "[-~～–—至]";
    const bonus = "(?:[·•.]?[0-9]+薪)?";
    const makeRange = (a, b) => {
      const lo = Math.min(a, b);
      const hi = Math.max(a, b);
      return {
        range: {
          min: Math.round(lo * 100) / 100,
          max: Math.round(hi * 100) / 100,
        },
        reason: "ok",
        decodedText: workRaw,
        fontDecoded: dec.decoded,
        decodeMethod: dec.method,
      };
    };

    // 区间：万/年
    let m = t.match(new RegExp("^" + num + sep + num + "万\\/年$"));
    if (m) {
      return makeRange(
        (parseFloat(m[1]) * 10) / 12,
        (parseFloat(m[2]) * 10) / 12
      );
    }

    // 区间：万（月薪）
    m = t.match(new RegExp("^" + num + sep + num + "万(?:\\/月)?" + bonus + "$"));
    if (m) return makeRange(parseFloat(m[1]) * 10, parseFloat(m[2]) * 10);

    // 区间：K / k / 千
    m = t.match(
      new RegExp("^" + num + sep + num + "(?:K|千)(?:\\/月)?" + bonus + "$", "i")
    );
    if (m) return makeRange(parseFloat(m[1]), parseFloat(m[2]));

    // 区间：元/月 或 纯元
    m = t.match(new RegExp("^" + num + sep + num + "元(?:\\/月)?" + bonus + "$"));
    if (m) return makeRange(parseFloat(m[1]) / 1000, parseFloat(m[2]) / 1000);

    // 单值：万/年
    m = t.match(new RegExp("^" + num + "万\\/年$"));
    if (m) {
      const v = (parseFloat(m[1]) * 10) / 12;
      return makeRange(v, v);
    }

    // 单值：万 / K / 千 / 元/月
    m = t.match(new RegExp("^" + num + "万(?:\\/月)?" + bonus + "$"));
    if (m) {
      const v = parseFloat(m[1]) * 10;
      return makeRange(v, v);
    }
    m = t.match(new RegExp("^" + num + "(?:K|千)(?:\\/月)?" + bonus + "$", "i"));
    if (m) {
      const v = parseFloat(m[1]);
      return makeRange(v, v);
    }
    m = t.match(new RegExp("^" + num + "元(?:\\/月)?" + bonus + "$"));
    if (m) {
      const v = parseFloat(m[1]) / 1000;
      return makeRange(v, v);
    }

    return { range: null, reason: "unrecognized" };
  }

  /**
   * 兼容函数：解析 BOSS 直聘薪资文本为 {min, max}（单位：K/月）或 null。
   */
  function parseSalaryText(text) {
    return parseSalaryDetail(text).range;
  }

  /**
   * 评估岗位薪资是否满足期望区间 + 岗位顶薪封顶配置。
   * 三道防线：
   * 1. 期望下限 salaryMin：岗位顶薪 pMax >= salaryMin（过滤太低岗位）
   * 2. 期望上限 salaryMax：默认「排除底薪≥上限」时要求 pMin < salaryMax（固定薪资=salaryMax不误杀），直接拦掉 20-40K / 40-70K 等高档位岗位
   * 3. 岗位顶薪封顶 salaryHardMax：硬性要求岗位标示最高薪资 pMax <= salaryHardMax（例如填 20K 时，连 12-30K / 15-40K / 20-40K / 40-70K 统统拦截）
   */
  function evaluateSalary(salaryText, element = null) {
    const min = Number(state.salaryMin) || 0;
    const max = Number(state.salaryMax) || 0;
    const hardMax = Number(state.salaryHardMax) || 0;
    if (min <= 0 && max <= 0 && hardMax <= 0) {
      return { pass: true, parsed: true, reason: "no_limit", range: null };
    }

    const detail = parseSalaryDetail(salaryText, element);
    if (!detail.range) {
      return {
        pass: Boolean(state.salaryAllowUnparsed),
        parsed: false,
        reason: detail.reason,
        range: null,
        decodedText: detail.decodedText || String(salaryText || "").trim(),
        fontDecoded: Boolean(detail.fontDecoded),
      };
    }

    const { min: pMin, max: pMax } = detail.range;
    const lowerOk = min <= 0 || pMax >= min;
    let upperOk = true;
    if (max > 0) {
      if (state.salaryExcludeFloorAtMax) {
        upperOk = pMin < max || (pMin === max && pMax === max);
      } else {
        upperOk = pMin <= max;
      }
    }
    const hardMaxOk = hardMax <= 0 || pMax <= hardMax;

    const pass = lowerOk && upperOk && hardMaxOk;
    let reason = "matched";
    if (!lowerOk) reason = "below_min";
    else if (!hardMaxOk && !upperOk) reason = "above_max";
    else if (!upperOk) reason = "above_max";
    else if (!hardMaxOk) reason = "above_hard_max";

    return {
      pass,
      parsed: true,
      reason,
      range: detail.range,
      decodedText: detail.decodedText || String(salaryText || "").trim(),
      fontDecoded: Boolean(detail.fontDecoded),
    };
  }

  function isSalaryInRange(salaryText, element = null) {
    return evaluateSalary(salaryText, element).pass;
  }

  class ErrorHandler {
    static handle(error, context = '') {
      const errorInfo = {
        message: error.message,
        stack: error.stack,
        context,
        timestamp: new Date().toISOString()
      };

      console.error(`[${context}]`, error);

      if (state.settings && state.settings.errorReporting) {
        this.report(errorInfo);
      }

      return errorInfo;
    }

    static async wrap(fn, context) {
      try {
        return await fn();
      } catch (error) {
        return this.handle(error, context);
      }
    }

    static report(errorInfo) {
      console.log('Error reported:', errorInfo);
    }
  }

  class DOMCache {
    static cache = new Map();
    static maxAge = CONFIG.PERFORMANCE.DOM_CACHE_MAX_AGE;

    static get(selector) {
      const cached = this.cache.get(selector);
      if (
        cached &&
        cached.element &&
        cached.element.isConnected &&
        Date.now() - cached.time < this.maxAge
      ) {
        return cached.element;
      }

      const element = document.querySelector(selector);
      if (element) {
        this.cache.set(selector, { element, time: Date.now() });
      } else {
        this.cache.delete(selector);
      }
      return element;
    }

    static getAll(selector) {
      return document.querySelectorAll(selector);
    }

    static clear() {
      this.cache.clear();
    }

    static remove(selector) {
      this.cache.delete(selector);
    }
  }

  class ManagedSet {
    constructor(maxSize = 500) {
      this.items = new Set();
      this.maxSize = maxSize;
    }

    add(item) {
      if (this.items.size >= this.maxSize) {
        const firstItem = this.items.values().next().value;
        this.items.delete(firstItem);
      }
      this.items.add(item);
    }

    has(item) {
      return this.items.has(item);
    }

    delete(item) {
      return this.items.delete(item);
    }

    clear() {
      this.items.clear();
    }

    get size() {
      return this.items.size;
    }

    toArray() {
      return Array.from(this.items);
    }
  }

  class EventManager {
    static listeners = new Map();

    static add(element, event, handler, options = {}) {
      const key = `${element.id || element.className || element.tagName}-${event}-${Date.now()}`;

      if (this.listeners.has(key)) {
        this.remove(key);
      }

      element.addEventListener(event, handler, options);
      this.listeners.set(key, { element, event, handler });
      return key;
    }

    static remove(key) {
      const listener = this.listeners.get(key);
      if (listener) {
        listener.element.removeEventListener(
          listener.event,
          listener.handler
        );
        this.listeners.delete(key);
      }
    }

    static removeAll() {
      this.listeners.forEach((_, key) => this.remove(key));
    }

    static getByElement(element) {
      const results = [];
      this.listeners.forEach((listener, key) => {
        if (listener.element === element) {
          results.push({ key, ...listener });
        }
      });
      return results;
    }
  }

  class DOMUtils {
    static async waitForAndAct(selector, action, options = {}) {
      const {
        timeout = 5000,
        retryInterval = 100,
        maxRetries = 3
      } = options;

      for (let i = 0; i < maxRetries; i++) {
        try {
          const element = await Core.waitForElement(selector, timeout);
          if (element) {
            const result = await action(element);
            return result;
          }
        } catch (error) {
          if (i === maxRetries - 1) throw error;
          await Core.delay(retryInterval);
        }
      }
      return null;
    }

    static async clickElement(selector, options = {}) {
      return this.waitForAndAct(selector, async (element) => {
        await Core.simulateClick(element);
        return true;
      }, options);
    }

    static async inputText(selector, text, options = {}) {
      return this.waitForAndAct(selector, async (element) => {
        element.textContent = "";
        element.focus();
        document.execCommand("insertText", false, text);
        return true;
      }, options);
    }

    static debounce(fn, delay = CONFIG.UI.DEBOUNCE_DELAY) {
      let timer = null;
      return function (...args) {
        if (timer) clearTimeout(timer);
        timer = setTimeout(() => fn.apply(this, args), delay);
      };
    }

    static throttle(fn, delay = CONFIG.UI.DEBOUNCE_DELAY) {
      let lastTime = 0;
      return function (...args) {
        const now = Date.now();
        if (now - lastTime >= delay) {
          lastTime = now;
          return fn.apply(this, args);
        }
      };
    }
  }

  class StorageManager {
    static setItem(key, value) {
      try {
        localStorage.setItem(
          key,
          typeof value === "string" ? value : JSON.stringify(value)
        );
        return true;
      } catch (error) {
        Core.log(`设置存储项 ${key} 失败: ${error.message}`);
        return false;
      }
    }

    static getItem(key, defaultValue = null) {
      try {
        const value = localStorage.getItem(key);
        return value !== null ? value : defaultValue;
      } catch (error) {
        Core.log(`获取存储项 ${key} 失败: ${error.message}`);
        return defaultValue;
      }
    }

    static addRecordWithLimit(storageKey, record, currentSet, limit) {
      try {
        if (currentSet.has(record)) {
          return;
        }

        let records = this.getParsedItem(storageKey, []);
        records = Array.isArray(records) ? records : [];

        if (records.length >= limit) {
          records.shift();
        }

        records.push(record);
        currentSet.add(record);
        this.setItem(storageKey, records);

        console.log(
          `存储管理: 添加记录${records.length >= limit ? "并删除最早记录" : ""
          }，当前${storageKey}数量: ${records.length}/${limit}`
        );
      } catch (error) {
        console.log(`存储管理出错: ${error.message}`);
      }
    }

    static getParsedItem(storageKey, defaultValue = []) {
      try {
        const data = this.getItem(storageKey);
        return data ? JSON.parse(data) : defaultValue;
      } catch (error) {
        Core.log(`解析存储记录出错: ${error.message}`);
        return defaultValue;
      }
    }

    static ensureStorageLimits() {
      const limitConfigs = [
        {
          key: CONFIG.STORAGE_KEYS.PROCESSED_HRS,
          set: state.hrInteractions.processedHRs,
          limit: CONFIG.STORAGE_LIMITS.PROCESSED_HRS,
        },
        {
          key: CONFIG.STORAGE_KEYS.SENT_GREETINGS_HRS,
          set: state.hrInteractions.sentGreetingsHRs,
          limit: CONFIG.STORAGE_LIMITS.SENT_GREETINGS_HRS,
        },
        {
          key: CONFIG.STORAGE_KEYS.SENT_RESUME_HRS,
          set: state.hrInteractions.sentResumeHRs,
          limit: CONFIG.STORAGE_LIMITS.SENT_RESUME_HRS,
        },
        {
          key: CONFIG.STORAGE_KEYS.SENT_IMAGE_RESUME_HRS,
          set: state.hrInteractions.sentImageResumeHRs,
          limit: CONFIG.STORAGE_LIMITS.SENT_IMAGE_RESUME_HRS,
        },
      ];

      limitConfigs.forEach(({ key, set, limit }) => {
        const records = this.getParsedItem(key, []);
        if (records.length > limit) {
          const trimmedRecords = records.slice(-limit);
          this.setItem(key, trimmedRecords);

          set.clear();
          trimmedRecords.forEach((record) => set.add(record));

          console.log(
            `存储管理: 清理${key}记录，从${records.length}减少到${trimmedRecords.length}`
          );
        }
      });
    }
  }

  /**
   * 已投递记录与分级防重投管理
   * - 支持 5 种防重策略：hr_job（同公司+同职位+同HR · 推荐默认）、company_hr、company_job、company、off
   * - 支持「同公司最多投递次数」防外包刷屏 + 「冷却天数」自动解锁老记录
   * - 存储：localStorage["deliveredRecords"] = JSON 数组
   */
  class DeliveredRecordManager {
    /** 归一化字段：小写 + 去首尾空白 + 折叠多余空格 */
    static _normalize(str) {
      return String(str || "")
        .trim()
        .toLowerCase()
        .replace(/\s+/g, " ");
    }

    /**
     * 清洗 HR 显示姓名：去除 BOSS 页面可能黏连的在线/活跃标签与「·HR/·招聘者」头衔后缀
     */
    static _cleanHrDisplayName(raw) {
      let s = String(raw || "")
        .replace(/[\r\n\t]+/g, " ")
        .trim();
      if (!s) return "";
      // 剥离头衔后缀（如 "张先生·HR"、"李女士 · 招聘经理"）
      if (/[·•|｜/]/.test(s)) {
        s = s.split(/[·•|｜/]/)[0].trim();
      }
      // 剥离黏连的活跃度/在线状态后缀
      s = s
        .replace(
          /(?:刚刚活跃|今日活跃|昨日活跃|3日内活跃|本周活跃|本月活跃|近半年活跃|半年前活跃|在线)+$/g,
          ""
        )
        .trim();
      return s;
    }

    /** 归一化 HR 姓名用于精准查重 */
    static normalizeHrName(hrName) {
      return this._normalize(this._cleanHrDisplayName(hrName));
    }

    /**
     * 由职位/公司/薪资（可选附加 HR 名）生成唯一 key
     * - 3 参（或 hrName 为空）返回 "title|company|salary"（兼容旧记录与既有单测）
     * - 4 参且 hrName 非空返回 "title|company|salary|hrName"（支持同公司同职位多 HR 独立存盘）
     */
    static makeKey(title, company, salary, hrName = "") {
      const base = [
        this._normalize(title),
        this._normalize(company),
        this._normalize(salary),
      ].join("|");
      const normHr = this.normalizeHrName(hrName);
      return normHr ? `${base}|${normHr}` : base;
    }

    /** 判断某条记录是否在防重冷却期内（cooldownDays <= 0 表示永久有效） */
    static _isWithinCooldown(record, cooldownDays = 0, now = Date.now()) {
      const days = Math.max(0, Number(cooldownDays) || 0);
      if (days <= 0) return true;
      const ts = Number(record?.lastAppliedAt || record?.firstAppliedAt || 0);
      if (!ts) return true;
      return now - ts < days * 24 * 60 * 60 * 1000;
    }

    /** 获取某家公司在冷却期内的全部有效投递记录 */
    static getActiveCompanyRecords(company, { cooldownDays = 0, now = Date.now() } = {}) {
      const normalizedCompany = this._normalize(company);
      if (!normalizedCompany) return [];
      return this.getAll().filter(
        (r) =>
          r &&
          this._normalize(r.company) === normalizedCompany &&
          this._isWithinCooldown(r, cooldownDays, now)
      );
    }

    /** 统计某家公司在冷却期内已投递的独立次数（按 职位+HR 去重） */
    static countCompanyRecords(company, { cooldownDays = 0, now = Date.now() } = {}) {
      const active = this.getActiveCompanyRecords(company, { cooldownDays, now });
      if (active.length === 0) return 0;
      const uniq = new Set();
      for (const r of active) {
        const t = this._normalize(r.title);
        const h = this.normalizeHrName(r.hrName);
        uniq.add(`${t}|${h || r.key || ""}`);
      }
      return uniq.size;
    }

    /**
     * 投递前查重（兼容旧接口）：查询某公司是否存在任意已投递记录
     * @param {string} company - 公司名
     * @returns {boolean} 该公司是否已投递过（公司名为空时返回 false，避免误杀）
     */
    static isDelivered(company) {
      const normalizedCompany = this._normalize(company);
      if (!normalizedCompany) return false;
      return this.getAll().some(
        (r) => this._normalize(r.company) === normalizedCompany
      );
    }

    /**
     * 分级防重投核心校验
     * - stage="card"：卡片上若抓不到 HR 名，绝不误杀，放行交由详情页精准判
     * - stage="detail"：已拿到完整公司/职位/HR名/jobId，严格按所选策略 + 同公司上限 + 冷却期判断
     * - 在默认 hr_job 模式下：若当前岗位拿到平台唯一 jobId 且与已有记录 jobId 不同，直接识别为 HR 新开职位放行！
     * @returns {{ blocked: boolean, reason: string, matchedRecord: Object|null, companyCount: number }}
     */
    static checkDuplicate({
      company = "",
      title = "",
      hrName = "",
      jobId = "",
      mode = DEDUP_MODES.HR_JOB,
      companyLimit = 0,
      cooldownDays = 0,
      stage = "detail",
      now = Date.now(),
    } = {}) {
      const normalizedMode = normalizeDedupMode(mode);
      if (normalizedMode === DEDUP_MODES.OFF) {
        return { blocked: false, reason: "off", matchedRecord: null, companyCount: 0 };
      }

      const normCompany = this._normalize(company);
      if (!normCompany) {
        return {
          blocked: false,
          reason: "no_company",
          matchedRecord: null,
          companyCount: 0,
        };
      }

      const activeRecords = this.getActiveCompanyRecords(company, {
        cooldownDays,
        now,
      });
      if (activeRecords.length === 0) {
        return { blocked: false, reason: "pass", matchedRecord: null, companyCount: 0 };
      }

      const companyCount = this.countCompanyRecords(company, {
        cooldownDays,
        now,
      });
      const normTitle = this._normalize(title);
      const normHr = this.normalizeHrName(hrName);
      const normJobId = this._normalize(jobId);

      if (normalizedMode === DEDUP_MODES.COMPANY) {
        return {
          blocked: true,
          reason: "same_company",
          matchedRecord: activeRecords[0],
          companyCount,
        };
      }

      if (normalizedMode === DEDUP_MODES.COMPANY_JOB && normTitle) {
        const hit = activeRecords.find((r) => {
          if (this._normalize(r.title) !== normTitle) return false;
          // 若双方均有明确平台 jobId 且不相同，说明是该公司新发布的职位，放行
          const rJobId = this._normalize(r.jobId);
          if (normJobId && rJobId && normJobId !== rJobId) return false;
          return true;
        });
        if (hit) {
          return {
            blocked: true,
            reason: "same_company_job",
            matchedRecord: hit,
            companyCount,
          };
        }
      }

      if (normalizedMode === DEDUP_MODES.COMPANY_HR && normHr) {
        const hit = activeRecords.find(
          (r) => this.normalizeHrName(r.hrName) === normHr
        );
        if (hit) {
          return {
            blocked: true,
            reason: "same_company_hr",
            matchedRecord: hit,
            companyCount,
          };
        }
      }

      if (normalizedMode === DEDUP_MODES.HR_JOB && normTitle) {
        if (normHr) {
          const hit = activeRecords.find((r) => {
            if (
              this._normalize(r.title) !== normTitle ||
              this.normalizeHrName(r.hrName) !== normHr
            ) {
              return false;
            }
            // 同公司+同职位名+同HR，但平台 jobId 明确不同 -> 是该 HR 重开的新职位，直接放行！
            const rJobId = this._normalize(r.jobId);
            if (normJobId && rJobId && normJobId !== rJobId) return false;
            return true;
          });
          if (hit) {
            return {
              blocked: true,
              reason: "same_hr_job",
              matchedRecord: hit,
              companyCount,
            };
          }
        } else if (stage === "detail") {
          // 详情页仍缺失 HR 名时，仅匹配同样无 HR 名的旧同职位记录，绝不误杀其他已知 HR
          const hit = activeRecords.find((r) => {
            if (
              this._normalize(r.title) !== normTitle ||
              this.normalizeHrName(r.hrName)
            ) {
              return false;
            }
            const rJobId = this._normalize(r.jobId);
            if (normJobId && rJobId && normJobId !== rJobId) return false;
            return true;
          });
          if (hit) {
            return {
              blocked: true,
              reason: "same_hr_job",
              matchedRecord: hit,
              companyCount,
            };
          }
        }
      }

      // 同公司次数上限保护（防止某家外包公司刷屏 30 个岗位耗光今日额度）
      const limit = Math.max(0, Number(companyLimit) || 0);
      if (limit > 0 && companyCount >= limit) {
        return {
          blocked: true,
          reason: "company_limit_reached",
          matchedRecord: activeRecords[0],
          companyCount,
        };
      }

      return { blocked: false, reason: "pass", matchedRecord: null, companyCount };
    }

    /** 生成面向普通用户的跳过原因提示文案 */
    static formatBlockReason(result, { company = "", title = "", hrName = "", companyLimit = 0 } = {}) {
      const cleanHr = this._cleanHrDisplayName(hrName);
      switch (result?.reason) {
        case "same_hr_job":
          return `跳过（已投过该HR同职位）：${title || "未知职位"} @ ${company || "未知公司"}${cleanHr ? `（HR: ${cleanHr}）` : ""}`;
        case "same_company_hr":
          return `跳过（已投过该HR）：${title || "未知职位"} @ ${company || "未知公司"}${cleanHr ? `（HR: ${cleanHr}）` : ""}`;
        case "same_company_job":
          return `跳过（同公司该职位已投过）：${title || "未知职位"} @ ${company || "未知公司"}`;
        case "same_company":
          return `跳过（同公司不重投模式）：${company || "未知公司"}（${title || "未知职位"}）`;
        case "company_limit_reached":
          return `跳过（同公司已达上限 ${result.companyCount}/${companyLimit} 次，防单家刷屏）：${company || "未知公司"}（${title || "未知职位"}）`;
        default:
          return `跳过（命中防重投）：${title || "未知职位"} @ ${company || "未知公司"}`;
      }
    }

    /** 从 localStorage 读取全部记录（数组） */
    static getAll() {
      return StorageManager.getParsedItem(
        CONFIG.STORAGE_KEYS.DELIVERED_RECORDS,
        []
      );
    }

    /** 关键词搜索（公司/职位/HR/地点/薪资 模糊匹配，不区分大小写） */
    static search(keyword) {
      const records = this.getAll();
      const kw = this._normalize(keyword);
      if (!kw) return records;
      return records.filter((r) =>
        `${r.company} ${r.title} ${r.hrName || ""} ${r.location || ""} ${r.salary}`
          .toLowerCase()
          .includes(kw)
      );
    }

    /**
     * 新增/更新一条投递记录
     * - 同公司同职位但 HR 不同：独立存盘，互不覆盖（支持同一公司 5 个 HR 全部记录）
     * - 同职位+公司+薪资且 HR 相同（或任一方缺 HR 名）：更新 lastAppliedAt 并补全缺失字段
     * - 写入后按 lastAppliedAt 倒序，并按上限裁剪
     * @returns {boolean} 是否为新增（true）或仅更新（false）
     */
    static addRecord({ title, company, salary, location = "", hrName = "", jobId = "" }) {
      try {
        const titleStr = String(title || "").trim();
        const companyStr = String(company || "").trim();
        const salaryStr = String(salary || "").trim();
        const cleanHrName = this._cleanHrDisplayName(hrName);
        const jobIdStr = String(jobId || "").trim();
        // 职位 + 公司均为空时无法构成有效记录，跳过（薪资缺失允许记录）
        if (!titleStr && !companyStr) {
          Core.log("跳过记录：职位与公司均为空");
          return false;
        }
        const baseKey = this.makeKey(titleStr, companyStr, salaryStr);
        const normHr = this.normalizeHrName(cleanHrName);
        const normJobId = this._normalize(jobIdStr);
        const fullKey = normHr
          ? this.makeKey(titleStr, companyStr, salaryStr, normHr)
          : baseKey;
        const jobScopedKey = normJobId ? `${fullKey}#${normJobId}` : fullKey;
        const records = this.getAll();
        const now = Date.now();

        const isSameJobIdCompatible = (r) => {
          const rJobId = this._normalize(r.jobId);
          // 双方均有明确 jobId 且不同 -> 视为新发布的职位，独立存盘不覆盖
          if (normJobId && rJobId && normJobId !== rJobId) return false;
          return true;
        };

        let existing = null;
        if (normJobId) {
          existing = records.find(
            (r) => r.key === jobScopedKey || (r.jobId && this._normalize(r.jobId) === normJobId)
          );
        }
        if (!existing && normHr) {
          existing =
            records.find((r) => r.key === fullKey && isSameJobIdCompatible(r)) ||
            records.find((r) => {
              const rBase = this.makeKey(r.title, r.company, r.salary);
              if (rBase !== baseKey) return false;
              const rHr = this.normalizeHrName(r.hrName);
              return (!rHr || rHr === normHr) && isSameJobIdCompatible(r);
            });
        } else if (!existing) {
          existing =
            records.find((r) => r.key === baseKey && isSameJobIdCompatible(r)) ||
            records.find(
              (r) =>
                this.makeKey(r.title, r.company, r.salary) === baseKey &&
                isSameJobIdCompatible(r)
            );
        }

        if (existing) {
          existing.lastAppliedAt = now;
          existing.location = existing.location || String(location || "").trim();
          existing.hrName = existing.hrName || cleanHrName;
          existing.jobId = existing.jobId || jobIdStr;
          // 若旧记录字段为空而本次有值，补齐
          if (!existing.title && titleStr) existing.title = titleStr;
          if (!existing.company && companyStr) existing.company = companyStr;
          if (!existing.salary && salaryStr) existing.salary = salaryStr;
          this._save(records);
          Core.log(
            `更新已投递记录: ${titleStr || "(未知职位)"} @ ${companyStr || "(未知公司)"}${cleanHrName ? `（HR: ${cleanHrName}）` : ""}`
          );
          return false;
        }

        // 若同一 fullKey 已有其他 jobId 的旧记录，使用带 jobId 的独立键避免冲突
        const hasFullKeyConflict = records.some((r) => r.key === fullKey);
        const keyToStore = hasFullKeyConflict && normJobId ? jobScopedKey : normHr ? fullKey : baseKey;
        records.push({
          key: keyToStore,
          title: titleStr,
          company: companyStr,
          salary: salaryStr,
          location: String(location || "").trim(),
          hrName: cleanHrName,
          jobId: jobIdStr,
          firstAppliedAt: now,
          lastAppliedAt: now,
        });

        this._save(records);
        Core.log(
          `新增已投递记录: ${titleStr || "(未知职位)"} @ ${companyStr || "(未知公司)"}${cleanHrName ? `（HR: ${cleanHrName}）` : ""}（共 ${records.length} 条）`
        );
        return true;
      } catch (error) {
        Core.log(`新增已投递记录失败: ${error.message}`);
        return false;
      }
    }

    /** 按 key 删除单条 */
    static removeRecord(key) {
      try {
        const records = this.getAll();
        const next = records.filter((r) => r.key !== key);
        this._save(next);
        Core.log(`删除已投递记录: ${key}（剩余 ${next.length} 条）`);
        return true;
      } catch (error) {
        Core.log(`删除已投递记录失败: ${error.message}`);
        return false;
      }
    }

    /** 清空全部 */
    static clearAll() {
      this._save([]);
      Core.log("已清空全部已投递记录");
      return true;
    }

    /**
     * 合并导入的远端记录（按 key 取并集）
     * - 同 key：firstAppliedAt 取较早，lastAppliedAt 取较晚，缺失字段互补
     * - 不同 key：直接并入
     * 合并后写回 localStorage 并同步 state
     * @returns {{merged:number, added:number, updated:number}}
     */
    static mergeImported(remoteRecords) {
      try {
        const remote = Array.isArray(remoteRecords) ? remoteRecords : [];
        const local = this.getAll();
        const map = new Map();

        // 先放本地（按规范 key 映射，同时建立 baseKey 回退以兼容旧版 3 段导出文件）
        for (const r of local) {
          if (r && r.key) map.set(r.key, { ...r });
        }

        let added = 0;
        let updated = 0;

        for (const r of remote) {
          if (!r || !r.key) continue;
          let cur = map.get(r.key);
          if (!cur) {
            const remoteBase = this.makeKey(r.title, r.company, r.salary);
            const remoteHr = this.normalizeHrName(r.hrName);
            for (const existing of map.values()) {
              if (this.makeKey(existing.title, existing.company, existing.salary) !== remoteBase) {
                continue;
              }
              const exHr = this.normalizeHrName(existing.hrName);
              if (!remoteHr || !exHr || remoteHr === exHr) {
                cur = existing;
                break;
              }
            }
          }
          if (!cur) {
            map.set(r.key, { ...r });
            added++;
          } else {
            cur.firstAppliedAt = Math.min(
              Number(cur.firstAppliedAt) || Date.now(),
              Number(r.firstAppliedAt) || Date.now()
            );
            cur.lastAppliedAt = Math.max(
              Number(cur.lastAppliedAt) || 0,
              Number(r.lastAppliedAt) || 0
            );
            cur.location = cur.location || r.location || "";
            cur.hrName = cur.hrName || r.hrName || "";
            cur.title = cur.title || r.title || "";
            cur.company = cur.company || r.company || "";
            cur.salary = cur.salary || r.salary || "";
            updated++;
          }
        }

        const merged = Array.from(map.values());
        this._save(merged);
        Core.log(
          `导入合并完成：新增 ${added} 条，更新 ${updated} 条，共 ${merged.length} 条`
        );
        return { merged: merged.length, added, updated };
      } catch (error) {
        Core.log(`合并导入记录失败: ${error.message}`);
        return { merged: 0, added: 0, updated: 0 };
      }
    }

    /** 持久化 + 同步 state + 超限裁剪 */
    static _save(records) {
      let list = Array.isArray(records) ? records : [];
      const limit = CONFIG.STORAGE_LIMITS.DELIVERED_RECORDS;
      if (list.length > limit) {
        // 按 lastAppliedAt 升序，丢弃最旧
        list.sort((a, b) => (a.lastAppliedAt || 0) - (b.lastAppliedAt || 0));
        list = list.slice(list.length - limit);
      }
      // 常规按 lastAppliedAt 倒序，便于列表直接展示
      list.sort((a, b) => (b.lastAppliedAt || 0) - (a.lastAppliedAt || 0));
      StorageManager.setItem(CONFIG.STORAGE_KEYS.DELIVERED_RECORDS, list);
      state.deliveredRecords = list;
    }
  }

  /**
   * WebDAV 同步管理（手动导出/导入）
   * 跨域请求依赖 GM_xmlhttpRequest + 脚本头的 @connect 白名单
   */
  class WebDAVManager {
    /** 读取并归一化当前配置 */
    static _config() {
      const { url, path, username, password } = state.webdav || {};
      const baseUrl = String(url || "").trim().replace(/\/+$/, "");
      const filePath = String(path || CONFIG.WEBDAV.DEFAULT_PATH).trim();
      return { baseUrl, filePath, username, password, fullUrl: baseUrl + filePath };
    }

    /** Basic Auth 头 */
    static _authHeader(username, password) {
      if (!username && !password) return {};
      try {
        const token = btoa(
          unescape(encodeURIComponent(`${username || ""}:${password || ""}`))
        );
        return { Authorization: `Basic ${token}` };
      } catch (e) {
        return {};
      }
    }

    /** Promise 化的 GM_xmlhttpRequest */
    static _request({ method, url, headers = {}, data = null, timeout }) {
      return new Promise((resolve, reject) => {
        GM_xmlhttpRequest({
          method,
          url,
          headers,
          timeout: timeout || CONFIG.WEBDAV.TIMEOUT,
          data: data || undefined,
          onload: (resp) => resolve(resp),
          onerror: (err) => reject(new Error("网络错误：请检查 URL/网络/账号")),
          ontimeout: () => reject(new Error("请求超时")),
        });
      });
    }

    /**
     * 测试连接（OPTIONS 探测）
     * @returns {{ok:boolean, message:string}}
     */
    static async testConnection() {
      const { baseUrl, username, password } = this._config();
      if (!baseUrl) return { ok: false, message: "请先填写 WebDAV 服务器地址" };
      try {
        const resp = await this._request({
          method: "OPTIONS",
          url: baseUrl,
          headers: this._authHeader(username, password),
        });
        if (resp.status >= 200 && resp.status < 400) {
          return { ok: true, message: `连接成功（HTTP ${resp.status}）` };
        }
        if (resp.status === 401) {
          return { ok: false, message: "认证失败：账号或密码错误" };
        }
        return { ok: false, message: `服务器返回 HTTP ${resp.status}` };
      } catch (error) {
        return { ok: false, message: error.message || "连接失败" };
      }
    }

    /**
     * 导出到 WebDAV（PUT 整文件）
     * @returns {{ok:boolean, message:string, count:number}}
     */
    static async exportToWebDAV() {
      const { fullUrl, username, password } = this._config();
      if (!fullUrl) return { ok: false, message: "请先配置 WebDAV 地址", count: 0 };
      try {
        const records = DeliveredRecordManager.getAll();
        const payload = JSON.stringify({
          version: 1,
          exportedAt: Date.now(),
          records,
        });
        const resp = await this._request({
          method: "PUT",
          url: fullUrl,
          headers: {
            "Content-Type": "application/json; charset=utf-8",
            ...this._authHeader(username, password),
          },
          data: payload,
        });
        if (resp.status >= 200 && resp.status < 300) {
          return {
            ok: true,
            message: `导出成功：${records.length} 条记录（HTTP ${resp.status}）`,
            count: records.length,
          };
        }
        if (resp.status === 401) {
          return { ok: false, message: "认证失败：账号或密码错误", count: 0 };
        }
        if (resp.status === 409) {
          return {
            ok: false,
            message: "目标目录不存在（HTTP 409），请先在 WebDAV 创建对应目录",
            count: 0,
          };
        }
        return { ok: false, message: `导出失败（HTTP ${resp.status}）`, count: 0 };
      } catch (error) {
        return { ok: false, message: error.message || "导出失败", count: 0 };
      }
    }

    /**
     * 从 WebDAV 导入（GET 后按 key 合并）
     * @returns {{ok:boolean, message:string, added:number, updated:number}}
     */
    static async importFromWebDAV() {
      const { fullUrl, username, password } = this._config();
      if (!fullUrl) {
        return { ok: false, message: "请先配置 WebDAV 地址", added: 0, updated: 0 };
      }
      try {
        const resp = await this._request({
          method: "GET",
          url: fullUrl,
          headers: this._authHeader(username, password),
        });
        if (resp.status === 404) {
          return {
            ok: false,
            message: "远端文件不存在，请先导出一次",
            added: 0,
            updated: 0,
          };
        }
        if (resp.status === 401) {
          return { ok: false, message: "认证失败：账号或密码错误", added: 0, updated: 0 };
        }
        if (resp.status < 200 || resp.status >= 300) {
          return {
            ok: false,
            message: `导入失败（HTTP ${resp.status}）`,
            added: 0,
            updated: 0,
          };
        }
        const parsed = JSON.parse(resp.responseText || "{}");
        const records = Array.isArray(parsed.records)
          ? parsed.records
          : Array.isArray(parsed)
            ? parsed
            : [];
        const result = DeliveredRecordManager.mergeImported(records);
        return {
          ok: true,
          message: `导入成功：新增 ${result.added} 条，更新 ${result.updated} 条，共 ${result.merged} 条`,
          added: result.added,
          updated: result.updated,
        };
      } catch (error) {
        return {
          ok: false,
          message: error.message || "导入失败",
          added: 0,
          updated: 0,
        };
      }
    }
  }

  class StatePersistence {
    static saveState() {
      try {
        const stateMap = {
          aiReplyCount: state.ai.replyCount,
          lastAiDate: state.ai.lastAiDate,

          useAiReply: state.ai.useAiReply,
          useAutoSendResume: state.settings.useAutoSendResume,
          autoSendIntro: state.settings.autoSendIntro,
          onlyFollowUpUserInitiated: state.settings.onlyFollowUpUserInitiated,
          autoSendResumeOnRequest: state.settings.autoSendResumeOnRequest,
          autoSkipRejected: state.settings.autoSkipRejected,
          autoAgreeExchangeContact: state.settings.autoAgreeExchangeContact,
          chatSpeedMode: state.settings.chatSpeedMode || "balanced",
          chatPollMaxDepth: state.settings.chatPollMaxDepth,
          useAutoSendImageResume: state.settings.useAutoSendImageResume,
          imageResumeData: state.settings.imageResumeData,
          imageResumes: state.settings.imageResumes || [],
          greetingsList: state.settings.greetingsList || [],
          theme: state.ui.theme,
          clickDelay: state.settings.actionDelays.click,
          includeKeywords: state.includeKeywords,
          excludeKeywords: state.excludeKeywords,
          locationKeywords: state.locationKeywords,
          salaryMin: state.salaryMin,
          salaryMax: state.salaryMax,
          salaryHardMax: state.salaryHardMax,
          salaryExcludeFloorAtMax: state.salaryExcludeFloorAtMax,
          salaryAllowUnparsed: state.salaryAllowUnparsed,
          includeKeywordMatchMode: state.includeKeywordMatchMode,
          locationKeywordMatchMode: state.locationKeywordMatchMode,
          dailyApplyLimit: state.settings.dailyApplyLimit,
          randomDelayEnabled: state.settings.randomDelayEnabled,
          dedupMode: normalizeDedupMode(state.settings.dedupMode),
          dedupCompanyMaxCount: Math.max(
            0,
            parseInt(state.settings.dedupCompanyMaxCount, 10) || 0
          ),
          dedupCooldownDays: Math.max(
            0,
            parseInt(state.settings.dedupCooldownDays, 10) || 0
          ),
          skipDelivered:
            normalizeDedupMode(state.settings.dedupMode) !== DEDUP_MODES.OFF,
          communicationMode: state.settings.communicationMode,
          communicationIncludeKeywords:
            state.settings.communicationIncludeKeywords || "",
          communicationKeywordMatchMode: normalizeKeywordMatchMode(
            state.settings.communicationKeywordMatchMode
          ),
        };

        Object.entries(stateMap).forEach(([key, value]) => {
          StorageManager.setItem(key, value);
        });

        // WebDAV 配置（密码加密存储）
        if (state.webdav) {
          StorageManager.setItem("webdavUrl", state.webdav.url);
          StorageManager.setItem(
            "webdavPath",
            state.webdav.path || CONFIG.WEBDAV.DEFAULT_PATH
          );
          StorageManager.setItem("webdavUsername", state.webdav.username);
          StorageManager.setItem(
            "webdavPasswordEnc",
            _encryptWebdavPassword(state.webdav.password)
          );
        }
      } catch (error) {
        Core.log(`保存状态失败: ${error.message}`);
      }
    }

    static loadState() {
      try {
        const inc = StorageManager.getParsedItem("includeKeywords", []);
        state.includeKeywords = Array.isArray(inc) ? inc : [];

        const loc = StorageManager.getParsedItem("locationKeywords", []);
        state.locationKeywords = Array.isArray(loc)
          ? Array.from(
              new Set(loc.map((x) => String(x || "").trim()).filter(Boolean))
            )
          : [];

        const exc = StorageManager.getParsedItem("excludeKeywords", []);
        state.excludeKeywords = Array.isArray(exc) ? exc : [];

        state.salaryMin = parseFloat(StorageManager.getItem("salaryMin", "0")) || 0;
        state.salaryMax = parseFloat(StorageManager.getItem("salaryMax", "0")) || 0;
        state.salaryHardMax =
          parseFloat(StorageManager.getItem("salaryHardMax", "0")) || 0;
        state.salaryExcludeFloorAtMax = getStoredJSON(
          "salaryExcludeFloorAtMax",
          true
        );
        state.salaryAllowUnparsed = getStoredJSON("salaryAllowUnparsed", true);

        state.includeKeywordMatchMode = normalizeKeywordMatchMode(
          StorageManager.getItem("includeKeywordMatchMode", KEYWORD_MATCH_MODES.ANY)
        );
        state.locationKeywordMatchMode = KEYWORD_MATCH_MODES.ANY;

        const storedLimit = StorageManager.getItem("dailyApplyLimit", "100");
        state.settings.dailyApplyLimit = Math.max(
          0,
          parseInt(storedLimit, 10) || 0
        );
        state.settings.randomDelayEnabled = getStoredJSON(
          "randomDelayEnabled",
          true
        );
        state.settings.dedupMode = _resolveInitialDedupMode();
        state.settings.dedupCompanyMaxCount = _parseStoredNonNegInt(
          "dedupCompanyMaxCount",
          5
        );
        state.settings.dedupCooldownDays = _parseStoredNonNegInt(
          "dedupCooldownDays",
          14
        );
        state.settings.skipDelivered =
          state.settings.dedupMode !== DEDUP_MODES.OFF;
        state.settings.communicationMode =
          StorageManager.getItem("communicationMode", "new-only") || "new-only";
        state.settings.communicationIncludeKeywords =
          StorageManager.getItem("communicationIncludeKeywords", "") || "";
        state.settings.communicationKeywordMatchMode = normalizeKeywordMatchMode(
          StorageManager.getItem(
            "communicationKeywordMatchMode",
            KEYWORD_MATCH_MODES.ANY
          )
        );
        state.settings.autoSendIntro = getStoredJSON("autoSendIntro", true);
        state.settings.onlyFollowUpUserInitiated = getStoredJSON(
          "onlyFollowUpUserInitiated",
          true
        );
        state.settings.autoSendResumeOnRequest = getStoredJSON(
          "autoSendResumeOnRequest",
          true
        );
        state.settings.autoSkipRejected = getStoredJSON("autoSkipRejected", true);
        state.settings.autoAgreeExchangeContact = getStoredJSON(
          "autoAgreeExchangeContact",
          false
        );
        const savedSpeed = StorageManager.getItem("chatSpeedMode", "balanced");
        state.settings.chatSpeedMode = CONFIG.CHAT.SPEED_PROFILES[savedSpeed]
          ? savedSpeed
          : "balanced";
        state.settings.chatPollMaxDepth = Math.max(
          5,
          parseInt(StorageManager.getItem("chatPollMaxDepth", "60"), 10) || 60
        );

        const imageResumes = StorageManager.getParsedItem("imageResumes", []);
        if (Array.isArray(imageResumes))
          state.settings.imageResumes = imageResumes;

        if (localStorage.getItem("greetingsList") !== null) {
          const greetingsList = StorageManager.getParsedItem("greetingsList", []);
          if (Array.isArray(greetingsList)) {
            state.settings.greetingsList = greetingsList.map((g) => ({
              id: String((g && g.id) || Date.now() + Math.random()),
              content: String((g && g.content) || ""),
            }));
          }
        }

        // 同步今日投递计数
        ensureDailyApplyCounterFresh();

        // 已投递记录
        const delivered = StorageManager.getParsedItem(
          CONFIG.STORAGE_KEYS.DELIVERED_RECORDS,
          []
        );
        if (Array.isArray(delivered)) state.deliveredRecords = delivered;

        // WebDAV 配置（密码解密）
        state.webdav = state.webdav || {};
        state.webdav.url = StorageManager.getItem("webdavUrl", "") || "";
        state.webdav.path =
          StorageManager.getItem("webdavPath", CONFIG.WEBDAV.DEFAULT_PATH) ||
          CONFIG.WEBDAV.DEFAULT_PATH;
        state.webdav.username = StorageManager.getItem("webdavUsername", "") || "";
        state.webdav.password = _decryptWebdavPassword(
          StorageManager.getItem("webdavPasswordEnc", "") || ""
        );

        StorageManager.ensureStorageLimits();
        if (typeof ChatSessionManager !== "undefined") {
          ChatSessionManager.reload();
        }
      } catch (error) {
        Core.log(`加载状态失败: ${error.message}`);
      }
    }
  }

  class ActivationManager {
    static checkActivationStatus() {
      state.activation.isActivated = true;
      state.activation.cardKey = "PERSONAL_EDITION";
      return true;
    }
  }

  /**
   * 聊天会话状态持久化管理器（单一真相源）
   * 精确记录每个会话的：附带自我介绍已发标记、逐条发送进度、附件/图片简历已发标记、拒绝/不合适静默标记、上次消息指纹等
   * - 兼容旧版 sentGreetingsHRs / sentResumeHRs / sentImageResumeHRs，自动迁移不丢历史
   * - 每次写入与 localStorage 合并落盘，防止双标签页互相覆盖，且已发/已拒绝标记只进不退（除非手动重置）
   */
  class ChatSessionManager {
    static _cache = null;

    static _norm(str) {
      return String(str || "")
        .trim()
        .toLowerCase()
        .replace(/[·•]/g, "")
        .replace(/\s+/g, " ");
    }

    static buildIdentifiers({ uid = "", hrName = "", company = "", jobTitle = "" } = {}) {
      const nUid = this._norm(uid);
      const nName = this._norm(hrName);
      const nCompany = this._norm(company);
      const nJob = this._norm(jobTitle);

      const baseHrKey = nName || nCompany ? `hr:${nName}|${nCompany}` : "";
      const fullHrKey = baseHrKey && nJob ? `${baseHrKey}|${nJob}` : "";
      const legacyKey = nName || nCompany ? `${nName}-${nCompany}` : "";
      const uidKey = nUid ? `uid:${nUid}` : "";

      const primaryKey = uidKey || fullHrKey || baseHrKey || `unknown:${Date.now()}`;
      const aliases = Array.from(
        new Set([uidKey, fullHrKey, baseHrKey, legacyKey].filter(Boolean))
      );

      return {
        primaryKey,
        uidKey,
        fullHrKey,
        baseHrKey,
        legacyKey,
        aliases,
      };
    }

    static _loadMap() {
      const raw = StorageManager.getParsedItem(
        CONFIG.STORAGE_KEYS.CHAT_SESSIONS,
        {}
      );
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
        return {};
      }
      return raw;
    }

    static reload() {
      this._cache = this._loadMap();
      return this._cache;
    }

    static _ensureMap() {
      if (!this._cache) {
        this._cache = this._loadMap();
      }
      return this._cache;
    }

    static _mergeRecords(localRec, diskRec) {
      if (!diskRec) return localRec;
      if (!localRec) return diskRec;
      const newer = (localRec.updatedAt || 0) >= (diskRec.updatedAt || 0) ? localRec : diskRec;
      const older = newer === localRec ? diskRec : localRec;
      const aliases = Array.from(
        new Set([...(older.aliases || []), ...(newer.aliases || [])].filter(Boolean))
      );
      return {
        ...older,
        ...newer,
        aliases,
        hrName: newer.hrName || older.hrName || "",
        company: newer.company || older.company || "",
        jobTitle: newer.jobTitle || older.jobTitle || "",
        initiator:
          localRec.initiator === "user" || diskRec.initiator === "user"
            ? "user"
            : newer.initiator && newer.initiator !== "unknown"
              ? newer.initiator
              : older.initiator || "unknown",
        introSent: Boolean(localRec.introSent || diskRec.introSent),
        introSentCount: Math.max(
          Number(localRec.introSentCount) || 0,
          Number(diskRec.introSentCount) || 0
        ),
        introSentAt: Math.max(
          Number(localRec.introSentAt) || 0,
          Number(diskRec.introSentAt) || 0
        ),
        resumeSent: Boolean(localRec.resumeSent || diskRec.resumeSent),
        resumeSentAt: Math.max(
          Number(localRec.resumeSentAt) || 0,
          Number(diskRec.resumeSentAt) || 0
        ),
        imageResumeSent: Boolean(localRec.imageResumeSent || diskRec.imageResumeSent),
        imageResumeSentAt: Math.max(
          Number(localRec.imageResumeSentAt) || 0,
          Number(diskRec.imageResumeSentAt) || 0
        ),
        rejected: Boolean(localRec.rejected || diskRec.rejected),
        rejectReason: newer.rejectReason || older.rejectReason || "",
        rejectedAt: Math.max(
          Number(localRec.rejectedAt) || 0,
          Number(diskRec.rejectedAt) || 0
        ),
        updatedAt: Math.max(
          Number(localRec.updatedAt) || 0,
          Number(diskRec.updatedAt) || 0
        ),
      };
    }

    static _persistMap(map, skipDiskMerge = false) {
      let merged = { ...map };
      if (!skipDiskMerge) {
        const disk = this._loadMap();
        for (const [k, diskRec] of Object.entries(disk)) {
          if (!diskRec || typeof diskRec !== "object") continue;
          merged[k] = this._mergeRecords(merged[k], diskRec);
        }
      }

      const entries = Object.entries(merged);
      const limit = CONFIG.STORAGE_LIMITS.CHAT_SESSIONS || 3000;
      if (entries.length > limit) {
        entries.sort((a, b) => (b[1]?.updatedAt || 0) - (a[1]?.updatedAt || 0));
        merged = Object.fromEntries(entries.slice(0, limit));
      }

      this._cache = merged;
      StorageManager.setItem(CONFIG.STORAGE_KEYS.CHAT_SESSIONS, merged);
      return merged;
    }

    /**
     * 按主键与别名查找已有会话（避免同一 HR 不同岗位误并，同时兼容旧版 key）
     */
    static findSession(info = {}) {
      const map = this._loadMap();
      this._cache = map;
      const ids = this.buildIdentifiers(info);

      // 1. 精确主键命中
      if (ids.primaryKey && map[ids.primaryKey]) {
        return map[ids.primaryKey];
      }

      const all = Object.values(map);

      // 2. uid 精确匹配
      if (ids.uidKey) {
        const byUid = all.find(
          (r) => r && (r.key === ids.uidKey || (Array.isArray(r.aliases) && r.aliases.includes(ids.uidKey)))
        );
        if (byUid) return byUid;
      }

      // 若本次请求带有明确新 uid，则回退匹配绝不认领已绑定其他 uid 的旧会话
      // （防止几个月后同一 HR 新开同名职位生成全新 uid 会话时，误继承旧会话的已发/已拒绝状态！）
      const isDifferentBoundUid = (r) =>
        Boolean(
          ids.uidKey &&
            r &&
            typeof r.key === "string" &&
            r.key.startsWith("uid:") &&
            r.key !== ids.uidKey
        );

      // 3. 含岗位名的精确 HR 匹配
      if (ids.fullHrKey) {
        const byFull = all.find(
          (r) =>
            r &&
            !isDifferentBoundUid(r) &&
            (r.key === ids.fullHrKey || (Array.isArray(r.aliases) && r.aliases.includes(ids.fullHrKey)))
        );
        if (byFull) return byFull;
      }

      // 4. 同 HR + 同公司回退匹配（仅当已有记录未填岗位名或岗位名一致/互相包含时复用，避免误并同 HR 不同岗位）
      if (ids.baseHrKey) {
        const nJob = this._norm(info.jobTitle);
        const candidates = all.filter(
          (r) =>
            r &&
            !isDifferentBoundUid(r) &&
            (r.key === ids.baseHrKey ||
              (Array.isArray(r.aliases) &&
                (r.aliases.includes(ids.baseHrKey) ||
                  (ids.legacyKey && r.aliases.includes(ids.legacyKey)))))
        );
        if (candidates.length > 0) {
          if (!nJob) {
            // 列表项暂无岗位名：仅当唯一命中或所有候选均已拒绝时安全返回，否则等切入读取真实岗位名
            if (candidates.length === 1) return candidates[0];
            const exactBase = candidates.find((r) => r.key === ids.baseHrKey);
            if (exactBase) return exactBase;
          } else {
            const matched = candidates.find((r) => {
              const rJob = this._norm(r.jobTitle);
              return !rJob || rJob === nJob || rJob.includes(nJob) || nJob.includes(rJob);
            });
            if (matched) return matched;
          }
        }
      }

      return null;
    }

    /**
     * 获取或创建会话记录（自动迁移旧版 Set 标记）
     */
    static getOrCreate(info = {}) {
      const ids = this.buildIdentifiers(info);
      let existing = this.findSession(info);
      const now = Date.now();

      const map = this._ensureMap();
      // 仅当新版会话表中尚无该 HR+公司 的其他岗位记录时，才从旧版粗粒度 Set 迁移（避免同 HR 不同岗位误继承）
      const hasManagedSibling = Boolean(
        ids.baseHrKey &&
          Object.values(map).some(
            (r) =>
              r &&
              (!existing || r.key !== existing.key) &&
              (r.key === ids.baseHrKey ||
                (Array.isArray(r.aliases) &&
                  (r.aliases.includes(ids.baseHrKey) ||
                    (ids.legacyKey && r.aliases.includes(ids.legacyKey)))))
          )
      );

      const allowLegacyMigration = !hasManagedSibling;
      const legacyHitIntro =
        allowLegacyMigration &&
        Boolean(ids.legacyKey) &&
        state.hrInteractions.sentGreetingsHRs.has(ids.legacyKey);
      const legacyHitResume =
        allowLegacyMigration &&
        Boolean(ids.legacyKey) &&
        state.hrInteractions.sentResumeHRs.has(ids.legacyKey);
      const legacyHitImage =
        allowLegacyMigration &&
        Boolean(ids.legacyKey) &&
        state.hrInteractions.sentImageResumeHRs.has(ids.legacyKey);

      if (existing) {
        const mergedAliases = Array.from(
          new Set([...(existing.aliases || []), ...ids.aliases].filter(Boolean))
        );
        // 主键升级迁移：优先升级到 uidKey，其次从无岗位 baseHrKey 升级到含岗位 fullHrKey，并删除旧键防止同会话分裂
        const shouldUpgradeKey =
          (ids.uidKey && existing.key !== ids.uidKey) ||
          (!existing.key.startsWith("uid:") &&
            ids.fullHrKey &&
            existing.key === ids.baseHrKey);
        const nextKey = shouldUpgradeKey ? ids.primaryKey : existing.key;
        const oldKey = existing.key;

        const updated = {
          ...existing,
          key: nextKey,
          aliases: Array.from(new Set([...mergedAliases, oldKey, nextKey].filter(Boolean))),
          hrName: String(info.hrName || "").trim() || existing.hrName || "",
          company: String(info.company || "").trim() || existing.company || "",
          jobTitle: String(info.jobTitle || "").trim() || existing.jobTitle || "",
          introSent: Boolean(existing.introSent || legacyHitIntro),
          resumeSent: Boolean(existing.resumeSent || legacyHitResume),
          imageResumeSent: Boolean(existing.imageResumeSent || legacyHitImage),
          updatedAt: shouldUpgradeKey ? now : existing.updatedAt || now,
        };
        if (shouldUpgradeKey && oldKey && oldKey !== nextKey) {
          delete map[oldKey];
          map[nextKey] = updated;
          this._persistMap(map, true);
        } else {
          map[updated.key] = updated;
        }
        return updated;
      }

      const fresh = {
        key: ids.primaryKey,
        aliases: ids.aliases,
        hrName: String(info.hrName || "").trim(),
        company: String(info.company || "").trim(),
        jobTitle: String(info.jobTitle || "").trim(),
        initiator: legacyHitIntro ? "user" : "unknown",
        introSent: legacyHitIntro,
        introSentCount: legacyHitIntro ? 1 : 0,
        introSentAt: legacyHitIntro ? now : 0,
        resumeSent: legacyHitResume,
        resumeSentAt: legacyHitResume ? now : 0,
        lastResumeAttemptAt: 0,
        imageResumeSent: legacyHitImage,
        imageResumeSentAt: legacyHitImage ? now : 0,
        rejected: false,
        rejectReason: "",
        rejectedAt: 0,
        lastFriendMsgSig: "",
        lastPreviewSig: "",
        lastCheckedAt: 0,
        createdAt: now,
        updatedAt: now,
      };

      map[fresh.key] = fresh;
      this._persistMap(map);
      return fresh;
    }

    static update(keyOrInfo, patch = {}) {
      const session =
        typeof keyOrInfo === "string"
          ? this._ensureMap()[keyOrInfo] || null
          : this.getOrCreate(keyOrInfo);
      if (!session) return null;

      const now = Date.now();
      const next = {
        ...session,
        ...patch,
        aliases: Array.from(
          new Set([...(session.aliases || []), ...(patch.aliases || [])].filter(Boolean))
        ),
        updatedAt: now,
      };
      const map = this._ensureMap();
      map[next.key] = next;
      this._persistMap(map);
      return next;
    }

    static _syncLegacySet(session, storageKey, targetSet, limit) {
      const legacyKey = `${this._norm(session.hrName)}-${this._norm(session.company)}`;
      if (legacyKey && legacyKey !== "-") {
        StorageManager.addRecordWithLimit(storageKey, legacyKey, targetSet, limit);
      }
    }

    static markIntroProgress(sessionOrInfo, sentCount) {
      const session =
        typeof sessionOrInfo === "string"
          ? this._ensureMap()[sessionOrInfo]
          : this.getOrCreate(sessionOrInfo);
      if (!session) return null;
      return this.update(session.key, {
        introSentCount: Math.max(Number(session.introSentCount) || 0, Number(sentCount) || 0),
        introSentAt: Date.now(),
      });
    }

    static markIntroSent(sessionOrInfo, sentCount = 1) {
      const session =
        typeof sessionOrInfo === "string"
          ? this._ensureMap()[sessionOrInfo]
          : this.getOrCreate(sessionOrInfo);
      if (!session) return null;
      const updated = this.update(session.key, {
        introSent: true,
        introSentCount: Math.max(Number(session.introSentCount) || 0, Number(sentCount) || 1),
        introSentAt: Date.now(),
      });
      this._syncLegacySet(
        updated,
        CONFIG.STORAGE_KEYS.SENT_GREETINGS_HRS,
        state.hrInteractions.sentGreetingsHRs,
        CONFIG.STORAGE_LIMITS.SENT_GREETINGS_HRS
      );
      return updated;
    }

    static markResumeSent(sessionOrInfo) {
      const session =
        typeof sessionOrInfo === "string"
          ? this._ensureMap()[sessionOrInfo]
          : this.getOrCreate(sessionOrInfo);
      if (!session) return null;
      const updated = this.update(session.key, {
        resumeSent: true,
        resumeSentAt: Date.now(),
      });
      this._syncLegacySet(
        updated,
        CONFIG.STORAGE_KEYS.SENT_RESUME_HRS,
        state.hrInteractions.sentResumeHRs,
        CONFIG.STORAGE_LIMITS.SENT_RESUME_HRS
      );
      return updated;
    }

    static markImageResumeSent(sessionOrInfo) {
      const session =
        typeof sessionOrInfo === "string"
          ? this._ensureMap()[sessionOrInfo]
          : this.getOrCreate(sessionOrInfo);
      if (!session) return null;
      const updated = this.update(session.key, {
        imageResumeSent: true,
        imageResumeSentAt: Date.now(),
      });
      this._syncLegacySet(
        updated,
        CONFIG.STORAGE_KEYS.SENT_IMAGE_RESUME_HRS,
        state.hrInteractions.sentImageResumeHRs,
        CONFIG.STORAGE_LIMITS.SENT_IMAGE_RESUME_HRS
      );
      return updated;
    }

    static markInitiator(sessionOrInfo, initiator, extraPatch = {}) {
      const session =
        typeof sessionOrInfo === "string"
          ? this._ensureMap()[sessionOrInfo]
          : this.getOrCreate(sessionOrInfo);
      if (!session) return null;
      const valid = initiator === "user" || initiator === "hr" ? initiator : "unknown";
      // 一旦曾被确认为我方发起，不降级为 unknown
      const finalInitiator =
        session.initiator === "user" && valid === "unknown" ? "user" : valid;
      return this.update(session.key, {
        initiator: finalInitiator,
        ...extraPatch,
      });
    }

    static markRejected(sessionOrInfo, reason = "", friendMsgSig = "") {
      const session =
        typeof sessionOrInfo === "string"
          ? this._ensureMap()[sessionOrInfo]
          : this.getOrCreate(sessionOrInfo);
      if (!session) return null;
      const patch = {
        rejected: true,
        rejectReason: String(reason || "对方已拒绝/不合适").slice(0, 60),
        rejectedAt: Date.now(),
      };
      if (friendMsgSig) {
        patch.lastFriendMsgSig = friendMsgSig;
      }
      return this.update(session.key, patch);
    }

    static getAll() {
      const map = this._loadMap();
      this._cache = map;
      return Object.values(map).sort(
        (a, b) => (b?.updatedAt || 0) - (a?.updatedAt || 0)
      );
    }

    static search(keyword = "") {
      const kw = this._norm(keyword);
      const list = this.getAll();
      if (!kw) return list;
      return list.filter((s) =>
        `${s.hrName || ""} ${s.company || ""} ${s.jobTitle || ""} ${s.rejectReason || ""}`
          .toLowerCase()
          .includes(kw)
      );
    }

    static getSummaryCounts() {
      const list = this.getAll();
      let introSent = 0;
      let resumeSent = 0;
      let rejected = 0;
      let hrInitiated = 0;
      for (const s of list) {
        if (s.introSent) introSent++;
        if (s.resumeSent || s.imageResumeSent) resumeSent++;
        if (s.rejected) rejected++;
        if (s.initiator === "hr") hrInitiated++;
      }
      return { total: list.length, introSent, resumeSent, rejected, hrInitiated };
    }

    /**
     * 同窗口重开新职位沟通时重置本轮交互标记（跳过磁盘 OR 合并，避免旧标记覆盖新职位）
     */
    static reopenForNewPosition(key, { jobTitle = "", positionSig = "" } = {}) {
      const map = this._loadMap();
      const target = map[key];
      if (!target) return null;
      const legacyKey = `${this._norm(target.hrName)}-${this._norm(target.company)}`;
      if (legacyKey && legacyKey !== "-") {
        state.hrInteractions.sentGreetingsHRs.delete(legacyKey);
        state.hrInteractions.sentResumeHRs.delete(legacyKey);
        state.hrInteractions.sentImageResumeHRs.delete(legacyKey);
        StorageManager.setItem(
          CONFIG.STORAGE_KEYS.SENT_GREETINGS_HRS,
          Array.from(state.hrInteractions.sentGreetingsHRs)
        );
        StorageManager.setItem(
          CONFIG.STORAGE_KEYS.SENT_RESUME_HRS,
          Array.from(state.hrInteractions.sentResumeHRs)
        );
        StorageManager.setItem(
          CONFIG.STORAGE_KEYS.SENT_IMAGE_RESUME_HRS,
          Array.from(state.hrInteractions.sentImageResumeHRs)
        );
      }
      const now = Date.now();
      const next = {
        ...target,
        jobTitle: String(jobTitle || "").trim() || target.jobTitle || "",
        initiator: "unknown",
        introSent: false,
        introSentCount: 0,
        introSentAt: 0,
        resumeSent: false,
        resumeSentAt: 0,
        lastResumeAttemptAt: 0,
        imageResumeSent: false,
        imageResumeSentAt: 0,
        rejected: false,
        rejectReason: "",
        rejectedAt: 0,
        emptyRetryCount: 0,
        lastResetPositionSig: positionSig || target.lastResetPositionSig || "",
        updatedAt: now,
      };
      map[key] = next;
      this._persistMap(map, true);
      return next;
    }

    static resetSession(key) {
      const map = this._loadMap();
      const target = map[key];
      if (target) {
        const legacyKey = `${this._norm(target.hrName)}-${this._norm(target.company)}`;
        if (legacyKey && legacyKey !== "-") {
          state.hrInteractions.sentGreetingsHRs.delete(legacyKey);
          state.hrInteractions.sentResumeHRs.delete(legacyKey);
          state.hrInteractions.sentImageResumeHRs.delete(legacyKey);
          StorageManager.setItem(
            CONFIG.STORAGE_KEYS.SENT_GREETINGS_HRS,
            Array.from(state.hrInteractions.sentGreetingsHRs)
          );
          StorageManager.setItem(
            CONFIG.STORAGE_KEYS.SENT_RESUME_HRS,
            Array.from(state.hrInteractions.sentResumeHRs)
          );
          StorageManager.setItem(
            CONFIG.STORAGE_KEYS.SENT_IMAGE_RESUME_HRS,
            Array.from(state.hrInteractions.sentImageResumeHRs)
          );
        }
        delete map[key];
        this._persistMap(map, true);
        return true;
      }
      return false;
    }

    static clearAll() {
      this._cache = {};
      StorageManager.setItem(CONFIG.STORAGE_KEYS.CHAT_SESSIONS, {});
      state.hrInteractions.sentGreetingsHRs.clear();
      state.hrInteractions.sentResumeHRs.clear();
      state.hrInteractions.sentImageResumeHRs.clear();
      StorageManager.setItem(CONFIG.STORAGE_KEYS.SENT_GREETINGS_HRS, []);
      StorageManager.setItem(CONFIG.STORAGE_KEYS.SENT_RESUME_HRS, []);
      StorageManager.setItem(CONFIG.STORAGE_KEYS.SENT_IMAGE_RESUME_HRS, []);
      return true;
    }
  }

  /**
   * 聊天消息意图与防重发分析引擎（纯函数集合，便于单测与精准复用）
   */
  class ChatIntentAnalyzer {
    static normalizeText(text) {
      return String(text || "")
        .replace(/<[^>]*>/g, "")
        .replace(/[\u200B-\u200D\uFEFF]/g, "")
        .replace(/\s+/g, " ")
        .trim();
    }

    static normalizeForMatch(text) {
      return this.normalizeText(text)
        .toLowerCase()
        .replace(/[\s,，.。!！?？:：;；"'""''()（）\[\]【】{}~～\-—_·、]/g, "");
    }

    static _bigramOverlap(baseNorm, candidateNorm) {
      if (!baseNorm || !candidateNorm) return 0;
      if (baseNorm.length < 4 || candidateNorm.length < 4) {
        return baseNorm === candidateNorm ? 1 : 0;
      }
      const makeBigrams = (s) => {
        const set = new Set();
        for (let i = 0; i < s.length - 1; i++) {
          set.add(s.slice(i, i + 2));
        }
        return set;
      };
      const a = makeBigrams(baseNorm);
      const b = makeBigrams(candidateNorm);
      if (a.size === 0) return 0;
      let hit = 0;
      for (const bg of a) {
        if (b.has(bg)) hit++;
      }
      return hit / a.size;
    }

    /**
     * 剔除明确的正向/试探/引述否定语境，避免“非常合适”“看看合不合适”“你说你不匹配其实很合适”被误判为拒绝
     * 注意：严格限定必须带明确正向词或非否定前缀，绝不吞掉“不太合适/不合适/不匹配/暂不考虑”核心词干！
     */
    static _stripBenignContext(text) {
      return String(text || "")
        .replace(/["'「『“][^"'」』”]{1,24}["'」』”]/g, " ")
        .replace(
          /(?:不是|并非|并不是|并没有|没说|不算|别说|别觉得|你说|你觉得)(?:你|您)?(?:不太|不)?(?:合适|匹配|符合|对口|招满|不招)/g,
          " "
        )
        .replace(
          /(?:看看|看下|聊下|聊聊|评估下|了解一下|确认下)?(?:合不合适|是否合适|合适不|合适吗|适不适合|匹不匹配|是否匹配|匹配吗)/g,
          " "
        )
        .replace(/如果不合适(?:也没关系|就算了|再说)?/g, " ")
        .replace(
          /(?<![不没未暂非太])(?<!不是)(?<!并非)(?<!并不)(?<!不算)(?<!不太)(?<!没太)(?:非常|很|挺|蛮|十分|特别|比较|高度)(?:合适|匹配)/g,
          " "
        )
        .replace(
          /(?<![不没未暂非太])(?<!不是)(?<!并非)(?<!并不)(?<!不算)(?<!不太)(?:合适|匹配)(?:的话|就行|再约)/g,
          " "
        )
        .replace(/不考虑(?:加班|出差|通宵|996|大小周)/g, " ")
        .replace(
          /(?<![不没未暂再太])(?:可以|还|是否|愿意|会)考虑/g,
          " "
        )
        .replace(
          /(?<![不没未暂再太])考虑(?:一下|吗|过来|换城市|看机会|来我们)/g,
          " "
        )
        .replace(/(?:不用|不必|没关系)(?:抱歉|不好意思)/g, " ");
    }

    /**
     * 检测对方是否已明确拒绝 / 不合适 / 职位关闭（最高优先级）
     * 仅评估系统提示和对方最新一轮消息（recentFriendMessages，若无则取最后 3 条），避免被遥远历史闲聊误杀
     * @param {{ friendMessages?: string[], recentFriendMessages?: string[], systemMessages?: string[] }} input
     * @returns {{ rejected: boolean, reason: string, source: string, matchedText: string }}
     */
    static analyzeRejection({
      friendMessages = [],
      recentFriendMessages = [],
      systemMessages = [],
    } = {}) {
      const systemPatterns = [
        { re: /标记为不合适|已将.*不合适|对方.*不合适/, label: "系统提示：不合适" },
        { re: /职位已关闭|岗位已关闭|该职位已下线|职位已下线|职位已停招|已停止招聘/, label: "系统提示：职位已关闭" },
        { re: /已暂停招聘|暂停招聘/, label: "系统提示：暂停招聘" },
        { re: /无法继续沟通|已被对方屏蔽|已被对方拉黑|对方已关闭沟通/, label: "系统提示：沟通已终止" },
      ];

      for (const rawSys of systemMessages) {
        const sys = this.normalizeText(rawSys).toLowerCase();
        if (!sys) continue;
        for (const p of systemPatterns) {
          if (p.re.test(sys)) {
            return {
              rejected: true,
              reason: p.label,
              source: "system",
              matchedText: rawSys,
            };
          }
        }
      }

      const rejectPatterns = [
        {
          re: /(?:不太|暂不|暂时不|不是很|不是非常|不是特别|不是十分|并非很|并不|确实不|还是不|有点不|真不|实在不|不)(?:合适|适合)|(?:不太|暂不|暂时不|不怎么|不是很|不是非常|不是特别|并不)匹配|(?:经历|背景|经验|简历|目前|暂时|这边|我们).{0,6}不匹配|(?:不太|不)对口|(?:不太|不)符合(?:我们|岗位|职位|要求|条件)?|(?:不太|不)相符/,
          label: "不合适/不匹配",
        },
        {
          re: /暂不考虑|暂时不考虑|先不考虑|不考虑了|不再考虑|不太考虑|暂时不推进|暂不推进|先不推进|不推进了|无法推进|没办法推进|停止推进|终止流程|流程结束|未能通过|未通过筛选|初筛未过|初筛未通过|简历未通过|没通过面试|没通过筛选/,
          label: "暂不考虑/未通过",
        },
        {
          re: /已招满|招满了|招完了|满员了|岗位已满|职位已满|人已招满|已到岗|hc已满|hc满了|没有hc|无hc|hc暂停|暂停招聘|停止招聘|停招了|(?:这个|该|目前|暂时|这边|我们)?(?:岗位|职位)?(?:暂时)?不招了(?=$|[，。！!,.])|暂时不招|岗位已关闭|职位已关闭|岗位关闭|职位关闭|岗位已关|职位已关|岗位取消|职位取消|(?:岗位|职位|该岗位|该职位)下架了/,
          label: "已招满/暂停招聘",
        },
        {
          re: /经验不太(?:够|足|匹配|符合|对口)|经验不足|经验不够|年限不够|年限不符|学历不太符合|学历不符|学历不够|专业不对口|方向不太(?:匹配|一致|对口|符合)|方向不符|薪资超出|薪资给不到|给不到这个|预算不够|超出预算|超出薪资|期望薪资太高|期望太高/,
          label: "条件/薪资不符",
        },
        {
          re: /(?:感谢|谢谢).{0,10}(?:投递|关注|联系|简历|沟通).{0,16}(?:遗憾|抱歉|暂不|不太|未能|无法|祝您|祝你|早日找到|另寻)/,
          label: "礼貌婉拒",
        },
        {
          re: /很遗憾.{0,12}(?:未能|无法|不能|没能|不太|暂|不能推进|不匹配|不合适)|(?:抱歉|不好意思).{0,14}(?:暂时没有|目前没有|暂无合适|不太合适|不太匹配|无法推进|不能推进|招满|停招|暂不|不招|给不到)/,
          label: "婉拒回复",
        },
        {
          re: /祝(?:您|你)?(?:早日找到|求职顺利|前程似锦|找到心仪)|(?:后续|下次|以后)有机会再(?:合作|联系)/,
          label: "婉拒祝福收尾",
        },
      ];

      // 优先检查对方最新一轮回复（若未传入 recentFriendMessages，则检查最后 3 条）
      const messagesToCheck =
        recentFriendMessages && recentFriendMessages.length > 0
          ? recentFriendMessages.slice(-5)
          : (friendMessages || []).slice(-3);

      for (let i = messagesToCheck.length - 1; i >= 0; i--) {
        const raw = messagesToCheck[i];
        const clean = this.normalizeText(raw).toLowerCase();
        if (!clean) continue;
        // 忽略明显的反问句式（如 "老板说不招了？"）
        if (
          /[？?]\s*$/.test(clean) &&
          !/不太合适|不合适|不太适合|不太匹配|不匹配|招满|暂不考虑|抱歉|遗憾/.test(clean)
        ) {
          continue;
        }

        const sanitized = this._stripBenignContext(clean);
        for (const p of rejectPatterns) {
          if (p.re.test(sanitized)) {
            return {
              rejected: true,
              reason: p.label,
              source: "friend",
              matchedText: raw,
            };
          }
        }
      }

      return { rejected: false, reason: "", source: "", matchedText: "" };
    }

    /**
     * 检测对方是否正在索要简历（先校验拒绝/无需发送，再检查对方最新求简历卡片，其次文本）
     * @param {{ recentFriendMessages?: string[], friendMessages?: string[], cards?: Array<{text:string, cardType:string, direction?:string, isRecent?:boolean, hasAgreeBtn:boolean}> }} input
     */
    static analyzeResumeRequest({
      recentFriendMessages = [],
      friendMessages = [],
      cards = [],
    } = {}) {
      const targetMessages =
        recentFriendMessages && recentFriendMessages.length > 0
          ? recentFriendMessages.slice(-5)
          : (friendMessages || []).slice(-3);

      // 0. 如果最近消息中已经出现拒绝意图，绝不视为索要简历（连卡片也不点！）
      if (targetMessages.length > 0) {
        const rejection = this.analyzeRejection({
          recentFriendMessages: targetMessages,
        });
        if (rejection.rejected) {
          return {
            requested: false,
            viaCard: false,
            cardType: "",
            card: null,
            reason: "",
            blockedByRejection: true,
          };
        }
      }

      const declineResumeRe =
        /不用发简历|不需要简历|无需发简历|不用再发简历|简历不用发|已收到.{0,6}简历|收到.{0,6}简历|看过.{0,6}简历|已看.{0,6}简历|简历已收到|简历已看|暂时不用发|简历.{0,4}(?:发你了|发给你了|发过去了|已发给你)/;

      // 如果对方最新一句明确说了“不用发简历 / 已收到简历”，连旧卡片也直接拦截
      const latestText =
        targetMessages.length > 0
          ? this.normalizeText(targetMessages[targetMessages.length - 1])
          : "";
      if (latestText && declineResumeRe.test(latestText)) {
        return { requested: false, viaCard: false, cardType: "", card: null, reason: "" };
      }

      // 1. 检查对方最新发出的求简历请求卡片（限定 direction !== "myself" 且 isRecent !== false）
      for (let i = cards.length - 1; i >= 0; i--) {
        const card = cards[i];
        if (!card || !card.hasAgreeBtn) continue;
        if (card.direction === "myself") continue;
        if (card.isRecent === false) continue;
        if (card.cardType === "resume") {
          return {
            requested: true,
            viaCard: true,
            cardType: "resume",
            card,
            reason: "对方发送了求简历请求卡片",
          };
        }
      }

      if (targetMessages.length === 0) {
        return { requested: false, viaCard: false, cardType: "", card: null, reason: "" };
      }

      const requestPatterns = [
        /(?:发|传|给|投|来|看|提供|发一|发个|发下|发份|发一下|发我|发过来|发来).{0,8}(?:简历|cv|resume|履历|附件)/i,
        /(?:简历|cv|resume|履历|附件简历).{0,8}(?:发我|发过来|发一下|发一份|发个|传我|看看|看下|给一下|来一份)/i,
        /(?:方便|可以|能否|麻烦|请|能).{0,6}(?:发|给|传|看).{0,6}(?:一份|个|下)?(?:简历|cv|附件|履历|电子版)/i,
        /求简历|要一份简历|要个简历|要下简历|想看下?简历|看看(?:你的|您的)?简历|看下(?:你的|您的)?简历|发一份看看|发个电子版|附件简历发/,
      ];

      // 从最新一条往前检查，若对方刚说“不用发简历/已收到简历”则直接返回 false
      for (let i = targetMessages.length - 1; i >= 0; i--) {
        const clean = this.normalizeText(targetMessages[i]);
        if (!clean) continue;
        if (declineResumeRe.test(clean)) {
          return { requested: false, viaCard: false, cardType: "", card: null, reason: "" };
        }
        for (const re of requestPatterns) {
          if (re.test(clean)) {
            return {
              requested: true,
              viaCard: false,
              cardType: "",
              card: null,
              reason: `对方消息索要简历: "${clean.slice(0, 32)}"`,
            };
          }
        }
      }

      // 合并最近连续消息处理跨句表达（例如："方便的话" + "发一份简历我看看"）
      const joined = targetMessages.map((m) => this.normalizeText(m)).join(" ");
      if (joined && !declineResumeRe.test(joined)) {
        for (const re of requestPatterns) {
          if (re.test(joined)) {
            return {
              requested: true,
              viaCard: false,
              cardType: "",
              card: null,
              reason: `对方连续消息索要简历: "${joined.slice(0, 32)}"`,
            };
          }
        }
      }

      return { requested: false, viaCard: false, cardType: "", card: null, reason: "" };
    }

    /**
     * 检查是否存在非简历类交换卡片（如交换微信/手机号）
     */
    static findContactExchangeCard(cards = []) {
      for (let i = cards.length - 1; i >= 0; i--) {
        const card = cards[i];
        if (card && card.hasAgreeBtn && card.cardType === "contact") {
          return card;
        }
      }
      return null;
    }

    /**
     * 历史消息对账：判断我方是否已发过附带自我介绍（防止刷新/清缓存/跨设备重复发）
     */
    static detectAlreadySentIntro(
      myselfMessages = [],
      greetingsList = [],
      friendMessages = [],
      options = {}
    ) {
      const configured = (greetingsList || [])
        .map((g) => (typeof g === "string" ? g : g && g.content))
        .map((s) => this.normalizeText(s))
        .filter(Boolean);

      const normMyself = (myselfMessages || [])
        .map((m) => this.normalizeForMatch(m))
        .filter(Boolean);

      if (configured.length === 0) {
        return {
          alreadySent: true,
          matchedCount: 0,
          matchedIndices: [],
          totalConfigured: 0,
          nextStartIndex: 0,
          reason: "未配置自我介绍文案",
        };
      }

      const matchedIndices = [];
      configured.forEach((gText, idx) => {
        const gNorm = this.normalizeForMatch(gText);
        if (!gNorm) return;
        const headSlice = gNorm.length >= 14 ? gNorm.slice(0, 14) : gNorm;
        const tailSlice = gNorm.length >= 14 ? gNorm.slice(-14) : gNorm;

        const isHit = normMyself.some((mNorm) => {
          if (!mNorm) return false;
          // 短模板(<10字)要求精确相等，防止误伤短句
          if (gNorm.length < 10) {
            return mNorm === gNorm;
          }
          if (mNorm === gNorm || mNorm.includes(gNorm) || gNorm.includes(mNorm)) {
            return true;
          }
          if (gNorm.length >= 14 && (mNorm.includes(headSlice) || mNorm.includes(tailSlice))) {
            return true;
          }
          if (this._bigramOverlap(gNorm, mNorm) >= 0.72) {
            return true;
          }
          return false;
        });

        if (isHit) {
          matchedIndices.push(idx);
        }
      });

      // 计算从第 0 段起连续已发出的前缀段数，便于断点精确续发而不重发已发段落
      let contiguousMatched = 0;
      while (matchedIndices.includes(contiguousMatched)) {
        contiguousMatched++;
      }

      // 所有配置段落都已在历史中出现 -> 明确已发送完毕，绝不重发
      if (matchedIndices.length >= configured.length) {
        return {
          alreadySent: true,
          matchedCount: matchedIndices.length,
          matchedIndices,
          totalConfigured: configured.length,
          nextStartIndex: configured.length,
          reason: "聊天记录已包含全部附带自我介绍",
        };
      }

      // 若明确处于断点续发进行中（introSentCount > 0 且未发完），绝不被部分匹配抢先截断，继续从断点补发剩余段落
      if (options && options.inProgressResume) {
        return {
          alreadySent: false,
          matchedCount: matchedIndices.length,
          matchedIndices,
          totalConfigured: configured.length,
          nextStartIndex: Math.max(
            Number(options.introSentCount) || 0,
            contiguousMatched
          ),
          reason: "断点续发进行中，继续补发剩余段落",
        };
      }

      // 非断点态下：若历史已有部分模板且我方已发消息数 > 配置模板总数（说明历史曾发完或已改过模板新增段落），保守视为已发防骚扰
      if (matchedIndices.length > 0 && normMyself.length >= configured.length + 1) {
        return {
          alreadySent: true,
          matchedCount: matchedIndices.length,
          matchedIndices,
          totalConfigured: configured.length,
          nextStartIndex: configured.length,
          reason: `聊天记录已包含附带自我介绍（匹配 ${matchedIndices.length}/${configured.length} 条）`,
        };
      }

      // 成熟多轮旧对话保护（修正 P0-4：仅当我方自己已发过 >= 3 条不同消息且对方 >= 2 条时才视为用户已手动聊开的旧对话；
      // 绝不因 HR 刚秒回 2-3 条而误判我方已发过模板！）
      const realMyselfTexts = (myselfMessages || []).filter(
        (m) => m && m !== "[卡片/非文本消息]"
      );
      if (realMyselfTexts.length >= 3 && (friendMessages || []).length >= 2) {
        return {
          alreadySent: true,
          matchedCount: matchedIndices.length,
          matchedIndices,
          totalConfigured: configured.length,
          nextStartIndex: configured.length,
          reason: `已有成熟多轮对话（我方${realMyselfTexts.length}条 / 对方${friendMessages.length}条）`,
        };
      }

      return {
        alreadySent: false,
        matchedCount: matchedIndices.length,
        matchedIndices,
        totalConfigured: configured.length,
        nextStartIndex: contiguousMatched,
        reason: "",
      };
    }

    /**
     * 历史消息对账：判断我方是否已经发送过附件简历
     */
    static detectAlreadySentResume({
      myselfMessages = [],
      systemMessages = [],
      hasMyselfResumeCard = false,
    } = {}) {
      if (hasMyselfResumeCard) return true;
      const resumeSentRe =
        /已发送附件简历|发送了附件简历|附件简历已发送|已同意.{0,6}发送.{0,4}简历|我的附件简历|已向对方发送.{0,4}简历/;
      for (const msg of [...myselfMessages, ...systemMessages]) {
        const clean = this.normalizeText(msg);
        if (clean && resumeSentRe.test(clean)) {
          return true;
        }
      }
      return false;
    }

    /**
     * 判断当前对话是否由求职者（我方）主动发起第一条消息
     * 业务规则：仅当“我方先发第 1 条打招呼消息”时才接续发送模板话语；
     * 若是 HR 主动给我打招呼（第一条为对方消息 / 我方尚未发言），绝不被动发模板话语！
     */
    static isUserInitiatedConversation({
      firstSpeaker = "none",
      myselfMessages = [],
      friendMessages = [],
    } = {}) {
      if (
        (firstSpeaker === "myself" || firstSpeaker === "none") &&
        (myselfMessages || []).length >= 1
      ) {
        return {
          userInitiated: true,
          initiator: "user",
          reason: "我方主动发起首条消息",
        };
      }
      if (firstSpeaker === "friend") {
        return {
          userInitiated: false,
          initiator: "hr",
          reason: "对方(HR)主动打招呼，非我方发起",
        };
      }
      if ((myselfMessages || []).length === 0 && (friendMessages || []).length > 0) {
        return {
          userInitiated: false,
          initiator: "hr",
          reason: "仅存在对方消息，属HR主动打招呼",
        };
      }
      return {
        userInitiated: false,
        initiator: "unknown",
        reason: "暂无有效首条打招呼消息",
      };
    }

    /**
     * 为对方消息序列生成稳定指纹，用于判断“是不是同一条已处理过的消息”
     */
    static buildFriendMessageSignature(friendMessages = [], cards = []) {
      const normalized = (friendMessages || []).map((m) => this.normalizeText(m));
      const tail = normalized.slice(-2).join("||");
      const cardSig = (cards || [])
        .filter((c) => c && c.hasAgreeBtn)
        .map((c) => `${c.cardType}:${this.normalizeText(c.text).slice(0, 24)}`)
        .join("|");
      return `n=${normalized.length}|t=${tail}|c=${cardSig}`;
    }
  }

  class HRInteractionManager {
    /**
     * 实时获取当前聊天消息列表容器（绝不走 5 秒陈旧 DOMCache，防止切人后读错窗口）
     */
    static getChatListContainer() {
      const selectors = [
        ".chat-message .im-list",
        ".chat-record .im-list",
        ".chat-conversation .im-list",
        ".message-content .im-list",
        "ul.im-list",
        ".im-list",
      ];
      for (const sel of selectors) {
        const el = document.querySelector(sel);
        if (el && el.isConnected) return el;
      }
      return null;
    }

    /**
     * 解析当前激活聊天窗口的完整消息快照与对方信息
     */
    static collectConversationSnapshot(fallbackContext = {}) {
      const container = this.getChatListContainer();
      const myselfMessages = [];
      const friendMessages = [];
      const systemMessages = [];
      const recentFriendMessages = [];
      const cards = [];
      let hasMyselfResumeCard = false;
      let hasMyselfImage = false;
      let firstSpeaker = "none";
      let lastNewPositionIdx = -1;
      let lastNewPositionText = "";
      const newPositionPattern =
        /(?:沟通新职位|新沟通职位|沟通的新职位|职位已切换|切换到新职位|更换了沟通职位|正在与该boss沟通新职位|您正在沟通新职位)/i;
      const postNewMyselfMessages = [];
      const postNewFriendMessages = [];
      const postNewSystemMessages = [];
      let postNewFirstSpeaker = "none";
      let postNewHasMyselfResumeCard = false;

      if (container) {
        const items = Array.from(
          container.querySelectorAll("li.message-item, li[class*='item-']")
        );

        let lastMyselfIdx = -1;
        const parsedTimeline = [];

        items.forEach((li, idx) => {
          const cls = String(li.className || "");
          const isMyself =
            cls.includes("item-myself") || cls.includes("myself");
          const isFriend =
            cls.includes("item-friend") || cls.includes("friend");
          const isSystem =
            cls.includes("item-system") ||
            cls.includes("msg-system") ||
            cls.includes("item-tip") ||
            (!isMyself && !isFriend && Boolean(li.querySelector(".msg-system, .gray-tip, .chat-tip, .system-msg")));

          if (isSystem) {
            const sysText = ChatIntentAnalyzer.normalizeText(li.textContent || "");
            if (sysText) {
              systemMessages.push(sysText);
              if (newPositionPattern.test(sysText)) {
                lastNewPositionIdx = idx;
                lastNewPositionText = sysText;
                postNewMyselfMessages.length = 0;
                postNewFriendMessages.length = 0;
                postNewSystemMessages.length = 0;
                postNewFirstSpeaker = "none";
                postNewHasMyselfResumeCard = false;
              } else if (lastNewPositionIdx >= 0) {
                postNewSystemMessages.push(sysText);
              }
            }
            return;
          }

          if (isMyself) {
            if (firstSpeaker === "none") firstSpeaker = "myself";
            if (lastNewPositionIdx >= 0 && postNewFirstSpeaker === "none") {
              postNewFirstSpeaker = "myself";
            }
            lastMyselfIdx = idx;
            const resumeCard = li.querySelector(
              ".message-card-wrap, [class*='resume-card'], [class*='attach-resume'], .item-resume"
            );
            const rawText = ChatIntentAnalyzer.normalizeText(
              li.querySelector(".text span, .text, .msg-text")?.textContent ||
                li.textContent ||
                ""
            );
            if (
              resumeCard &&
              /简历|附件|\.pdf|\.docx?/i.test(
                ChatIntentAnalyzer.normalizeText(resumeCard.textContent || rawText)
              )
            ) {
              hasMyselfResumeCard = true;
              if (lastNewPositionIdx >= 0) postNewHasMyselfResumeCard = true;
            }
            if (li.querySelector("img.img-view, .image-message img, .message-img img")) {
              hasMyselfImage = true;
            }
            if (rawText) {
              myselfMessages.push(rawText);
              if (lastNewPositionIdx >= 0) postNewMyselfMessages.push(rawText);
            } else if (li.querySelector(".message-card-wrap, .job-card, img")) {
              myselfMessages.push("[卡片/非文本消息]");
              if (lastNewPositionIdx >= 0) postNewMyselfMessages.push("[卡片/非文本消息]");
            }
            return;
          }

          if (isFriend) {
            if (firstSpeaker === "none") firstSpeaker = "friend";
            if (lastNewPositionIdx >= 0 && postNewFirstSpeaker === "none") {
              postNewFirstSpeaker = "friend";
            }
            const cardWrap = li.querySelector(".message-card-wrap, .card-wrap");
            if (cardWrap) {
              const cardText = ChatIntentAnalyzer.normalizeText(
                cardWrap.textContent || ""
              );
              const buttons = Array.from(
                cardWrap.querySelectorAll(".card-btn, button, a[class*='btn']")
              );
              const agreeBtn = buttons.find((btn) => {
                const txt = (btn.textContent || "").trim();
                const isDisabled =
                  btn.disabled ||
                  btn.classList.contains("disabled") ||
                  btn.classList.contains("unable") ||
                  btn.classList.contains("btn-disabled");
                return (txt === "同意" || txt === "发送简历") && !isDisabled;
              });

              let cardType = "other";
              if (/简历|附件/.test(cardText)) {
                cardType = "resume";
              } else if (/微信|电话|手机|联系方式/.test(cardText)) {
                cardType = "contact";
              }

              cards.push({
                idx,
                direction: "friend",
                isRecent: false,
                text: cardText,
                cardType,
                hasAgreeBtn: Boolean(agreeBtn),
                agreeBtn: agreeBtn || null,
                cardEl: cardWrap,
              });
            }

            // 读取纯文本消息（避免把卡片按钮文案“同意/拒绝”混入拒绝词判定！）
            const textEl = li.querySelector(".text span, .text .msg-text, .text");
            let friendText = "";
            if (textEl && !textEl.closest(".message-card-wrap, .card-wrap")) {
              friendText = ChatIntentAnalyzer.normalizeText(textEl.textContent || "");
            } else if (!cardWrap) {
              friendText = ChatIntentAnalyzer.normalizeText(li.textContent || "");
            }

            if (friendText) {
              friendMessages.push(friendText);
              if (lastNewPositionIdx >= 0) postNewFriendMessages.push(friendText);
              parsedTimeline.push({ idx, text: friendText });
            }
          }
        });

        for (const entry of parsedTimeline) {
          if (entry.idx > lastMyselfIdx) {
            recentFriendMessages.push(entry.text);
          }
        }
        for (const card of cards) {
          card.isRecent = card.idx > lastMyselfIdx;
        }
      }

      // 额外检查聊天区域之外可能挂载的“职位已关闭/已标记不合适”横幅提示
      const bannerSelectors = [
        ".chat-conversation .chat-tip",
        ".chat-conversation .gray-tip",
        ".chat-conversation .boss-tip",
        ".chat-message .notice-bar",
        ".chat-editor .unable-tip",
        ".chat-editor .disabled-tip",
      ];
      for (const sel of bannerSelectors) {
        const el = document.querySelector(sel);
        if (el && Core._isElementVisible(el)) {
          const t = ChatIntentAnalyzer.normalizeText(el.textContent || "");
          if (t) {
            systemMessages.push(t);
            if (lastNewPositionIdx >= 0) postNewSystemMessages.push(t);
          }
        }
      }

      const headerInfo = Core.getActiveChatHeaderInfo();
      const hrName =
        headerInfo.hrName || String(fallbackContext.hrName || "").trim();
      const company =
        headerInfo.company || String(fallbackContext.company || "").trim();
      const jobTitle =
        headerInfo.jobTitle ||
        Core.getPositionName() ||
        String(fallbackContext.jobTitle || "").trim();
      const salary =
        headerInfo.salary || Core.getSalary() || String(fallbackContext.salary || "").trim();

      return {
        container,
        uid: String(fallbackContext.uid || "").trim(),
        hrName,
        company,
        jobTitle,
        salary,
        myselfMessages,
        friendMessages,
        recentFriendMessages,
        systemMessages,
        cards,
        firstSpeaker,
        hasMyselfResumeCard,
        hasMyselfImage,
        hasNewPositionDivider: lastNewPositionIdx >= 0,
        newPositionSig:
          lastNewPositionIdx >= 0 ? `${lastNewPositionIdx}|${lastNewPositionText}` : "",
        postNewMyselfMessages,
        postNewFriendMessages,
        postNewSystemMessages,
        postNewFirstSpeaker,
        postNewHasMyselfResumeCard,
        lastFriendSig: ChatIntentAnalyzer.buildFriendMessageSignature(
          friendMessages,
          cards
        ),
      };
    }

    /**
     * 兼容旧入口：委托给全新状态机 processConversation
     */
    static async handleHRInteraction(hrKey, context = {}) {
      const parts = String(hrKey || "").split("-");
      const fallback = {
        hrName: context.hrName || parts[0] || "",
        company: context.company || parts.slice(1).join("-") || "",
        ...context,
      };
      return this.processConversation(fallback);
    }

    /**
     * 单会话统一状态机处理器：
     * 优先级：1. 风控熔断 -> 2. 拒绝/不合适静默 -> 3. 历史自愈对账 -> 4. 岗位筛选 -> 5. 索要简历优先发简历 -> 6. 首次发自我介绍（严格仅一次） -> 7. 可选 AI 回复
     * @returns {Promise<{action:string, session:object|null, detail?:string}>}
     */
    static async processConversation(context = {}, options = {}) {
      if (!state.isRunning) {
        return { action: "stopped", session: null };
      }

      const risk = Core.detectRiskOrLimitModal();
      if (risk.hit) {
        Core._stopWithAlert(risk.message, "error");
        return { action: "risk_stopped", session: null };
      }

      const snapshot = this.collectConversationSnapshot(context);
      const label =
        `${snapshot.hrName || "未知HR"}` +
        (snapshot.company ? ` @ ${snapshot.company}` : "") +
        (snapshot.jobTitle ? `（${snapshot.jobTitle}）` : "");

      const session = ChatSessionManager.getOrCreate({
        uid: snapshot.uid,
        hrName: snapshot.hrName,
        company: snapshot.company,
        jobTitle: snapshot.jobTitle,
      });

      // ---- Step 0: 同窗口新开职位重启检测（解决几个月前投过同HR、如今重开新职位复用老聊天窗口的场景）----
      let currentSession = session;
      const hasDividerReset =
        snapshot.hasNewPositionDivider &&
        snapshot.newPositionSig &&
        snapshot.newPositionSig !== (currentSession.lastResetPositionSig || "") &&
        (currentSession.introSent || currentSession.rejected || currentSession.resumeSent);

      const oldNormJob = ChatSessionManager._norm(currentSession.jobTitle);
      const newNormJob = ChatSessionManager._norm(snapshot.jobTitle);
      const isJobSwitchedInSameWindow = Boolean(
        oldNormJob &&
          newNormJob &&
          oldNormJob !== newNormJob &&
          !oldNormJob.includes(newNormJob) &&
          !newNormJob.includes(oldNormJob) &&
          (currentSession.introSent || currentSession.rejected)
      );

      if (hasDividerReset || isJobSwitchedInSameWindow) {
        const reopened = ChatSessionManager.reopenForNewPosition(currentSession.key, {
          jobTitle: snapshot.jobTitle,
          positionSig:
            snapshot.newPositionSig ||
            `job:${newNormJob}|${snapshot.myselfMessages.length}`,
        });
        if (reopened) {
          currentSession = reopened;
          Core.log(
            `检测到与该 HR 开启新职位沟通，已自动解锁新一轮跟进：${label}`,
            "success"
          );
        }
      }

      // 若存在「沟通新职位」系统分割线，拒绝/发起方/历史对账仅看分割线之后的新职位消息，绝不被几个月前老职位污染
      const activeMyselfMessages = snapshot.hasNewPositionDivider
        ? snapshot.postNewMyselfMessages
        : snapshot.myselfMessages;
      const activeFriendMessages = snapshot.hasNewPositionDivider
        ? snapshot.postNewFriendMessages
        : snapshot.friendMessages;
      const activeSystemMessages = snapshot.hasNewPositionDivider
        ? snapshot.postNewSystemMessages
        : snapshot.systemMessages;
      const activeFirstSpeaker = snapshot.hasNewPositionDivider
        ? snapshot.postNewFirstSpeaker
        : snapshot.firstSpeaker;
      const activeHasMyselfResumeCard = snapshot.hasNewPositionDivider
        ? snapshot.postNewHasMyselfResumeCard
        : snapshot.hasMyselfResumeCard;

      // ---- Step 1: 拒绝 / 不合适 / 职位关闭检测（最高优先级）----
      if (state.settings.autoSkipRejected) {
        if (currentSession.rejected) {
          state.chatStats.rejectedSkippedCount++;
          UI.updateStatusBar();
          Core.log(
            `跳过已拒绝会话：${label}（${currentSession.rejectReason || "已标记不合适"}）`,
            "warn"
          );
          return { action: "skipped_rejected", session: currentSession };
        }

        const rejection = ChatIntentAnalyzer.analyzeRejection({
          recentFriendMessages: snapshot.recentFriendMessages,
          friendMessages: activeFriendMessages,
          systemMessages: activeSystemMessages,
        });
        if (rejection.rejected) {
          const updated = ChatSessionManager.markRejected(
            currentSession.key,
            rejection.reason,
            snapshot.lastFriendSig
          );
          state.chatStats.rejectedSkippedCount++;
          UI.updateStatusBar();
          Core.log(
            `检测到对方拒绝/终止，已标记不再发新消息：${label}（${rejection.reason}）`,
            "warn"
          );
          return { action: "marked_rejected", session: updated, detail: rejection.reason };
        }
      }

      // ---- Step 2: 会话发起方校验（须早于历史对账，避免给 HR 主动搭讪误标 introSent）----
      const initiation = ChatIntentAnalyzer.isUserInitiatedConversation({
        firstSpeaker: activeFirstSpeaker,
        myselfMessages: activeMyselfMessages,
        friendMessages: activeFriendMessages,
      });

      if (initiation.initiator === "user") {
        if (currentSession.initiator !== "user") {
          currentSession = ChatSessionManager.markInitiator(currentSession.key, "user");
        }
      } else if (
        state.settings.onlyFollowUpUserInitiated &&
        currentSession.initiator !== "user" &&
        !currentSession.introSent
      ) {
        if (initiation.initiator === "hr") {
          currentSession = ChatSessionManager.markInitiator(currentSession.key, "hr", {
            lastCheckedAt: Date.now(),
            lastPreviewSig: context.previewSig || currentSession.lastPreviewSig,
            lastFriendMsgSig: snapshot.lastFriendSig || currentSession.lastFriendMsgSig,
          });
          Core.log(
            `跳过 HR 主动招呼会话：${label}（非我方先发起第1条消息，不被动发送模板话语/简历）`
          );
          return { action: "skipped_hr_initiated", session: currentSession };
        }
        if (initiation.initiator === "unknown") {
          const nextEmptyRetries = (Number(currentSession.emptyRetryCount) || 0) + 1;
          ChatSessionManager.update(currentSession.key, {
            emptyRetryCount: nextEmptyRetries,
            lastCheckedAt: Date.now(),
            lastPreviewSig: context.previewSig || currentSession.lastPreviewSig,
          });
          Core.log(
            `跳过空会话：${label}（尚未检测到我方首条打招呼消息，若为手机端刚同步将自动复检）`
          );
          return { action: "skipped_empty_chat", session: currentSession };
        }
      }

      // ---- Step 3: 历史对账自愈（防刷新/跨设备重发附带自我介绍或简历，同时不拦截断点续发）----
      const inProgressResume =
        !currentSession.introSent && (Number(currentSession.introSentCount) || 0) > 0;
      const introHistoryCheck = ChatIntentAnalyzer.detectAlreadySentIntro(
        activeMyselfMessages,
        state.settings.greetingsList,
        activeFriendMessages,
        {
          inProgressResume,
          introSentCount: currentSession.introSentCount || 0,
        }
      );
      if (introHistoryCheck.alreadySent && !currentSession.introSent) {
        currentSession = ChatSessionManager.markIntroSent(
          currentSession.key,
          Math.max(
            introHistoryCheck.matchedCount,
            introHistoryCheck.totalConfigured,
            1
          )
        );
        Core.log(
          `历史对账：${label} ${introHistoryCheck.reason}，已补打「仅发一次」标记`
        );
      } else if (
        !currentSession.introSent &&
        introHistoryCheck.nextStartIndex > (Number(currentSession.introSentCount) || 0)
      ) {
        currentSession = ChatSessionManager.markIntroProgress(
          currentSession.key,
          introHistoryCheck.nextStartIndex
        );
      }

      const resumeHistorySent = ChatIntentAnalyzer.detectAlreadySentResume({
        myselfMessages: activeMyselfMessages,
        systemMessages: activeSystemMessages,
        hasMyselfResumeCard: activeHasMyselfResumeCard,
      });
      if (resumeHistorySent && !currentSession.resumeSent) {
        currentSession = ChatSessionManager.markResumeSent(currentSession.key);
        Core.log(`历史对账：${label} 已发送过附件简历，已自动补打标记`);
      }

      // ---- Step 3: 沟通岗位关键词过滤 ----
      if (
        state.settings.communicationIncludeKeywords &&
        state.settings.communicationIncludeKeywords.trim()
      ) {
        const includeKeywords = parseKeywords(
          state.settings.communicationIncludeKeywords
        );
        const targetPos = snapshot.jobTitle || Core.getPositionName() || "";
        const isMatch = matchKeywords(
          targetPos,
          includeKeywords,
          state.settings.communicationKeywordMatchMode
        );
        if (!isMatch) {
          ChatSessionManager.update(currentSession.key, {
            lastCheckedAt: Date.now(),
            lastPreviewSig: context.previewSig || currentSession.lastPreviewSig,
          });
          Core.log(
            `跳过非目标岗位：${label}，未满足${getKeywordMatchModeLabel(
              state.settings.communicationKeywordMatchMode
            )}[${includeKeywords.join(", ")}]`
          );
          return { action: "skipped_keyword", session: currentSession };
        }
      }

      // ---- Step 4: 对方索要简历优先处理（“那边如果要简历，你就发简历”）----
      const resumeReq = ChatIntentAnalyzer.analyzeResumeRequest({
        recentFriendMessages: snapshot.recentFriendMessages,
        friendMessages: snapshot.friendMessages,
        cards: snapshot.cards,
      });

      if (resumeReq.requested && state.settings.autoSendResumeOnRequest) {
        let acted = false;

        // 4A. 对方发来了求简历请求卡片 -> 直接点卡片上的「同意」
        if (resumeReq.viaCard && resumeReq.card && resumeReq.card.agreeBtn) {
          if (!currentSession.resumeSent) {
            Core.log(`对方请求附件简历卡片，点击「同意」：${label}`, "success");
            await Core.simulateClick(resumeReq.card.agreeBtn);
            await Core.humanDelay(Math.max(400, state.settings.actionDelays.click * 3));
            currentSession = ChatSessionManager.markResumeSent(currentSession.key);
            state.chatStats.resumeSentCount++;
            UI.updateStatusBar();
            acted = true;
          } else {
            Core.log(`已发过附件简历，忽略重复求简历卡片：${label}`);
          }
        } else {
          // 4B. 对方用文字索要简历 -> 发送附件简历（智能匹配岗位）及可选图片简历
          Core.log(`${resumeReq.reason} -> 准备发送简历：${label}`, "success");

          if (!currentSession.resumeSent) {
            const resumeCooldownMs = 3 * 60 * 1000;
            const inCooldown =
              currentSession.lastResumeAttemptAt &&
              Date.now() - currentSession.lastResumeAttemptAt < resumeCooldownMs &&
              snapshot.lastFriendSig === currentSession.lastFriendMsgSig;
            if (inCooldown) {
              Core.log(`简历发送冷却中（上次权限受限/失败），暂不重复弹窗：${label}`);
            } else {
              const sentResume = await this.sendResume(snapshot.jobTitle);
              if (sentResume) {
                currentSession = ChatSessionManager.markResumeSent(currentSession.key);
                state.chatStats.resumeSentCount++;
                UI.updateStatusBar();
                Core.log(`已成功向 ${label} 发送附件简历并标记`, "success");
                acted = true;
              } else {
                currentSession = ChatSessionManager.update(currentSession.key, {
                  lastResumeAttemptAt: Date.now(),
                });
              }
            }
          } else {
            Core.log(`附件简历已发送过，跳过重复发送：${label}`);
          }

          if (
            state.settings.useAutoSendImageResume &&
            state.settings.imageResumes &&
            state.settings.imageResumes.length > 0 &&
            !currentSession.imageResumeSent
          ) {
            const sentImg = await this.sendImageResume(snapshot.jobTitle);
            if (sentImg) {
              currentSession = ChatSessionManager.markImageResumeSent(currentSession.key);
              Core.log(`已成功向 ${label} 发送图片简历并标记`, "success");
              acted = true;
            }
          }
        }

        ChatSessionManager.update(currentSession.key, {
          lastFriendMsgSig: snapshot.lastFriendSig,
          lastCheckedAt: Date.now(),
          lastPreviewSig: context.previewSig || currentSession.lastPreviewSig,
        });
        return {
          action: acted ? "sent_resume_on_request" : "resume_already_sent",
          session: currentSession,
        };
      }

      // 可选：非简历类交换联系方式卡片（默认关闭，用户显式开启才自动同意）
      if (state.settings.autoAgreeExchangeContact) {
        const contactCard = ChatIntentAnalyzer.findContactExchangeCard(snapshot.cards);
        if (contactCard && contactCard.agreeBtn) {
          Core.log(`按配置自动同意交换联系方式卡片：${label}`);
          await Core.simulateClick(contactCard.agreeBtn);
          await Core.humanDelay(350);
          ChatSessionManager.update(currentSession.key, {
            lastFriendMsgSig: snapshot.lastFriendSig,
            lastCheckedAt: Date.now(),
          });
          return { action: "agreed_contact_card", session: currentSession };
        }
      }

      // ---- Step 5: 首次附带自我介绍（严格每会话只发一次并落盘标记）----
      if (
        state.settings.autoSendIntro &&
        !currentSession.introSent &&
        !currentSession.rejected
      ) {
        const sendResult = await this.sendGreetings(
          {
            ...context,
            hrName: snapshot.hrName,
            company: snapshot.company,
            jobTitle: snapshot.jobTitle,
            salary: snapshot.salary,
          },
          {
            sessionKey: currentSession.key,
            startIndex: currentSession.introSentCount || 0,
            expectedHrName: snapshot.hrName,
            expectedCompany: snapshot.company,
          }
        );

        if (sendResult.abortedByRejection) {
          return { action: "marked_rejected", session: ChatSessionManager.findSession(snapshot) };
        }

        if (sendResult.completed) {
          currentSession = ChatSessionManager.markIntroSent(
            currentSession.key,
            sendResult.sentCount
          );
          state.chatStats.introSentCount++;
          UI.updateStatusBar();
          Core.log(
            `附带自我介绍已发送完成（共 ${sendResult.sentCount} 条）并永久标记：${label}`,
            "success"
          );

          // 同步写入「已投递公司记录」
          try {
            DeliveredRecordManager.addRecord({
              title: snapshot.jobTitle,
              company: snapshot.company,
              salary: snapshot.salary,
              location: Core.getJobLocation(),
              hrName: snapshot.hrName,
            });
          } catch (e) {
            Core.log(`记录已投递信息出错（不影响主流程）: ${e.message}`);
          }

          // 若用户开启了首次沟通主动附带发简历/图片简历，在自我介绍后发送并标记
          await this._handleInitialResumeSending(currentSession, snapshot.jobTitle, label);

          ChatSessionManager.update(currentSession.key, {
            lastFriendMsgSig: snapshot.lastFriendSig,
            lastCheckedAt: Date.now(),
            lastPreviewSig: context.previewSig || currentSession.lastPreviewSig,
          });
          return { action: "sent_intro", session: currentSession };
        }

        // 发送未完全成功（例如中途停止或输入框不可用）：已发段落进度已记录，不误打 introSent=true
        return { action: "intro_incomplete", session: currentSession };
      }

      // ---- Step 6: 可选 AI 回复（默认关闭，且绝不重复回复同一条消息，绝不回复已拒绝会话）----
      const hasNewFriendContent =
        snapshot.recentFriendMessages.length > 0 &&
        snapshot.lastFriendSig &&
        snapshot.lastFriendSig !== currentSession.lastFriendMsgSig;

      if (
        state.settings.autoReply &&
        !currentSession.rejected &&
        hasNewFriendContent &&
        !options.skipAiReply
      ) {
        const replied = await Core.aiReply(
          snapshot.recentFriendMessages[snapshot.recentFriendMessages.length - 1]
        );
        if (replied) {
          ChatSessionManager.update(currentSession.key, {
            lastFriendMsgSig: snapshot.lastFriendSig,
            lastCheckedAt: Date.now(),
            lastPreviewSig: context.previewSig || currentSession.lastPreviewSig,
          });
          return { action: "ai_replied", session: currentSession };
        }
      }

      // 无须发送新消息，仅更新巡检状态与对方消息指纹
      ChatSessionManager.update(currentSession.key, {
        lastFriendMsgSig: snapshot.lastFriendSig || currentSession.lastFriendMsgSig,
        lastCheckedAt: Date.now(),
        lastPreviewSig: context.previewSig || currentSession.lastPreviewSig,
      });
      return { action: "noop", session: currentSession };
    }

    static async _handleInitialResumeSending(session, jobTitle, label) {
      if (!state.isRunning) return;
      if (state.settings.useAutoSendResume && !session.resumeSent) {
        const sentResume = await this.sendResume(jobTitle);
        if (sentResume) {
          ChatSessionManager.markResumeSent(session.key);
          state.chatStats.resumeSentCount++;
          UI.updateStatusBar();
          Core.log(`首次沟通已自动发送附件简历并标记：${label}`, "success");
        }
      }

      if (
        state.settings.useAutoSendImageResume &&
        state.settings.imageResumes &&
        state.settings.imageResumes.length > 0 &&
        !session.imageResumeSent
      ) {
        const sentImageResume = await this.sendImageResume(jobTitle);
        if (sentImageResume) {
          ChatSessionManager.markImageResumeSent(session.key);
          Core.log(`首次沟通已自动发送图片简历并标记：${label}`, "success");
        }
      }
    }

    static async countHRMessages() {
      const chatContainer = this.getChatListContainer();
      if (!chatContainer) return 0;
      const friendMessages = chatContainer.querySelectorAll(
        "li.message-item.item-friend"
      );
      return friendMessages.length;
    }

    static async hasHRResponded() {
      await Core.delay(Math.min(150, state.settings.actionDelays.click || 130));
      const chatContainer = this.getChatListContainer();
      if (!chatContainer) return false;
      const friendMessages = chatContainer.querySelectorAll(
        "li.message-item.item-friend"
      );
      return friendMessages.length > 0;
    }

    static hasCardMessage() {
      const snap = this.collectConversationSnapshot();
      return snap.cards.some((c) => c.hasAgreeBtn);
    }

    /**
     * 统计聊天容器中与目标归一化文本匹配的我方消息气泡数量（防止前一条晚到气泡冒充当前条）
     */
    static _countMatchingMyselfMessages(container, normTarget) {
      if (!container || !normTarget) return 0;
      const myItems = container.querySelectorAll("li.message-item.item-myself");
      let matched = 0;
      const headSlice = normTarget.length >= 12 ? normTarget.slice(0, 12) : normTarget;
      const tailSlice = normTarget.length >= 12 ? normTarget.slice(-12) : normTarget;
      for (const li of myItems) {
        const textNode = li.querySelector(".text span, .text, .msg-text") || li;
        const mNorm = ChatIntentAnalyzer.normalizeForMatch(textNode.textContent || "");
        if (!mNorm) continue;
        if (
          mNorm === normTarget ||
          (normTarget.length >= 8 &&
            (mNorm.includes(headSlice) ||
              mNorm.includes(tailSlice) ||
              mNorm.includes(normTarget) ||
              normTarget.includes(mNorm)))
        ) {
          matched++;
        }
      }
      return matched;
    }

    static _readInputText(inputBox) {
      if (!inputBox) return "";
      if (
        "value" in inputBox &&
        (inputBox.tagName === "TEXTAREA" || inputBox.tagName === "INPUT")
      ) {
        return String(inputBox.value || "").trim();
      }
      return String(inputBox.textContent || "").trim();
    }

    static _isSendBtnDisabled(sendButton) {
      if (!sendButton) return true;
      return Boolean(
        sendButton.disabled ||
          sendButton.classList.contains("disabled") ||
          sendButton.classList.contains("unable") ||
          sendButton.classList.contains("btn-disabled")
      );
    }

    static _writeInputText(inputBox, textToSend) {
      inputBox.focus();
      if (
        "value" in inputBox &&
        (inputBox.tagName === "TEXTAREA" || inputBox.tagName === "INPUT")
      ) {
        inputBox.value = textToSend;
        inputBox.dispatchEvent(new Event("input", { bubbles: true }));
        inputBox.dispatchEvent(new Event("change", { bubbles: true }));
        return;
      }

      inputBox.textContent = "";
      // 显式将选区光标定位到输入框内部，避免 execCommand 写入偏移或静默失效
      try {
        if (
          typeof window.getSelection === "function" &&
          typeof document.createRange === "function"
        ) {
          const range = document.createRange();
          range.selectNodeContents(inputBox);
          range.collapse(false);
          const sel = window.getSelection();
          if (sel) {
            sel.removeAllRanges();
            sel.addRange(range);
          }
        }
      } catch (_) {}

      let inserted = false;
      try {
        if (typeof document.execCommand === "function") {
          inserted = document.execCommand("insertText", false, textToSend);
        }
      } catch (_) {
        inserted = false;
      }

      const afterInsert = String(inputBox.textContent || "").trim();
      if (!inserted || afterInsert !== textToSend) {
        inputBox.textContent = textToSend;
      }

      try {
        inputBox.dispatchEvent(
          new InputEvent("input", {
            bubbles: true,
            data: textToSend,
            inputType: "insertText",
          })
        );
      } catch (_) {
        inputBox.dispatchEvent(new Event("input", { bubbles: true }));
      }
    }

    /**
     * 向当前聊天输入框原子级安全发送单条消息：
     * - 显式选区写入 + 等待发送按钮解锁（含 btn-disabled 检测）
     * - 内容级强落地校验（匹配本条文本的气泡计数严格 +1，杜绝前一条晚到气泡误判）
     * - 校验超时放宽至 3500ms，未落地时先复查气泡防重发再自动重试 1 次
     * @param {string} replyText - 回复文本
     * @param {object} [opts] - 可选参数 { maxRetries?: number }
     * @returns {Promise<boolean>} 是否真实发送落地
     */
    static async sendCustomReply(replyText, opts = {}) {
      try {
        const textToSend = String(replyText || "").trim();
        if (!textToSend) return false;

        const maxRetries = Math.max(
          0,
          Number.isFinite(Number(opts.maxRetries)) ? Number(opts.maxRetries) : 1
        );
        const normTarget = ChatIntentAnalyzer.normalizeForMatch(textToSend);
        const speedProfile = Core.getChatSpeedProfile();

        for (let attempt = 0; attempt <= maxRetries; attempt++) {
          if (!state.isRunning) return false;

          const inputBox = await Core.waitForElement(() => {
            return (
              document.querySelector("#chat-input") ||
              document.querySelector(".chat-input") ||
              document.querySelector('.chat-editor [contenteditable="true"]')
            );
          }, 3500);

          if (!inputBox) {
            Core.log("未找到聊天输入框，跳过发送", "warn");
            return false;
          }

          const beforeContainer = this.getChatListContainer();
          const beforeCount = beforeContainer
            ? beforeContainer.querySelectorAll("li.message-item.item-myself").length
            : 0;
          const beforeMatchCount = this._countMatchingMyselfMessages(
            beforeContainer,
            normTarget
          );

          this._writeInputText(inputBox, textToSend);

          // 等待至少 inputPreSendMs，并轮询等待发送按钮解除禁用（最长 360ms；按钮一解锁即刻发送）
          const preStart = Date.now();
          const minPreWait = Math.max(15, speedProfile.inputPreSendMs || 45);
          const maxPreWait = Math.max(minPreWait + 220, 360);
          let sendButton = null;
          let btnDisabled = true;

          while (Date.now() - preStart < maxPreWait) {
            if (!state.isRunning) return false;
            sendButton =
              document.querySelector(".btn-send") ||
              document.querySelector("button.btn-v2.btn-sure-v2");
            btnDisabled = this._isSendBtnDisabled(sendButton);
            if (!btnDisabled && Date.now() - preStart >= minPreWait) {
              break;
            }
            await Core.delay(25);
          }

          // 若发送按钮仍处于禁用态，补发一次 input 唤醒 Vue 响应
          if (btnDisabled && sendButton) {
            try {
              inputBox.dispatchEvent(new Event("input", { bubbles: true }));
            } catch (_) {}
            await Core.delay(90);
            btnDisabled = this._isSendBtnDisabled(sendButton);
          }

          let usedSendBtn = false;
          if (sendButton && !btnDisabled) {
            usedSendBtn = true;
            await Core.simulateClick(sendButton);
            // 重试轮额外补一次原生 click 兜底（防止部分浏览器忽略合成事件）
            if (attempt > 0 && typeof sendButton.click === "function") {
              await Core.delay(50);
              if (this._readInputText(inputBox)) {
                try {
                  sendButton.click();
                } catch (_) {}
              }
            }
          } else {
            const enterKeyEvent = new KeyboardEvent("keydown", {
              key: "Enter",
              keyCode: 13,
              code: "Enter",
              which: 13,
              bubbles: true,
            });
            inputBox.dispatchEvent(enterKeyEvent);
          }

          // 内容级强落地校验（最长等待 3500ms；气泡一上屏即毫秒级返回，绝不盲目提前放行）
          const checkStart = Date.now();
          const verifyTimeoutMs = 3500;
          const clearFallbackMs = Math.max(600, speedProfile.sendVerifyClearMs || 1200);

          while (Date.now() - checkStart < verifyTimeoutMs) {
            if (!state.isRunning) return false;
            await Core.delay(speedProfile.sendVerifyStepMs || 80);

            const elapsed = Date.now() - checkStart;
            const container = this.getChatListContainer();
            const curVal = this._readInputText(inputBox);

            if (container) {
              const myItems = container.querySelectorAll("li.message-item.item-myself");
              const curMatchCount = this._countMatchingMyselfMessages(
                container,
                normTarget
              );

              // 1. 最高置信度：包含本条正文的新我方气泡已渲染上屏 -> 立刻确认
              if (curMatchCount > beforeMatchCount) {
                return true;
              }

              // 2. 次高置信度：气泡数量确实新增且输入框已清空，且已稳定 >= 550ms（兼容平台转义/截断文本）
              if (myItems.length > beforeCount && !curVal && elapsed >= 550) {
                return true;
              }

              // 3. 极端 DOM 改版兜底：仅当页面完全检测不到 item-myself 节点（beforeCount===0）且按钮已清空输入框超过 clearFallbackMs
              if (
                beforeCount === 0 &&
                myItems.length === 0 &&
                !curVal &&
                usedSendBtn &&
                elapsed >= clearFallbackMs
              ) {
                return true;
              }
            } else if (!curVal && usedSendBtn && elapsed >= clearFallbackMs) {
              return true;
            }
          }

          // 超时前再复核一次气泡是否已上屏，避免边界时刻重复发送
          const finalContainer = this.getChatListContainer();
          if (
            finalContainer &&
            this._countMatchingMyselfMessages(finalContainer, normTarget) >
              beforeMatchCount
          ) {
            return true;
          }

          if (attempt < maxRetries && state.isRunning) {
            const risk = Core.detectRiskOrLimitModal();
            if (risk.hit) {
              Core._stopWithAlert(risk.message, "error");
              return false;
            }
            Core.log(
              `消息发送暂未确认落地，等待 450ms 后自动重试（第 ${attempt + 1}/${maxRetries} 次）`,
              "warn"
            );
            await Core.delay(450);
          }
        }

        Core.log("消息发送后未检测到气泡落地，判定为发送失败", "warn");
        return false;
      } catch (error) {
        ErrorHandler.handle(error, "HRInteractionManager.sendCustomReply");
        Core.log(`发送消息出错: ${error.message}`, "error");
        return false;
      }
    }

    /**
     * 根据职位JD用AI微调打招呼语
     */
    static async tailorGreetingWithAI(baseGreeting, context = {}) {
      try {
        const jd = (context.jd || "").trim();
        if (!baseGreeting || !baseGreeting.trim() || !jd) return null;

        const materials = (state.settings.greetingsList || [])
          .map((g) => g && g.content)
          .filter(Boolean)
          .join("\n");

        const systemPrompt =
          "你是求职打招呼语优化助手。请根据职位JD对给定的打招呼语进行微调：" +
          "必须完整保留原打招呼语中的身份信息和真实内容，不得编造任何新经历；" +
          "可从提供的自我介绍素材中挑选1-2个与该JD最相关的技能或亮点自然融入；" +
          "语气礼貌口语化，总长度不超过原打招呼语的1.5倍；" +
          "只输出微调后的打招呼语文本本身，不要输出引号、解释、前缀或任何多余内容。";

        const userMessage =
          `职位名称：${context.jobTitle || "未知"}\n` +
          `职位JD：${jd}\n\n` +
          `原打招呼语：\n${baseGreeting}\n\n` +
          `自我介绍素材（其余条目仅作参考，不要全部照搬）：\n${materials}`;

        const reply = await Core.requestAi(userMessage, systemPrompt);
        const cleaned = String(reply || "")
          .trim()
          .replace(/^["'「『《]+/, "")
          .replace(/["'」』》]+$/, "")
          .replace(/[*`#]+/g, "")
          .trim();

        if (
          !cleaned ||
          cleaned.length > 600 ||
          cleaned === baseGreeting.trim()
        ) {
          return null;
        }
        return cleaned;
      } catch (error) {
        ErrorHandler.handle(error, "HRInteractionManager.tailorGreetingWithAI");
        return null;
      }
    }

    /**
     * 逐条发送附带自我介绍（支持断点续发、逐条落盘、每条前防切换与防拒绝复查）
     * @returns {Promise<{completed:boolean, sentCount:number, abortedByRejection?:boolean}>}
     */
    static async sendGreetings(context = {}, opts = {}) {
      try {
        const validItems = (state.settings.greetingsList || [])
          .map((g) => String((g && g.content) || "").trim())
          .filter(Boolean);

        if (validItems.length === 0) {
          return { completed: false, sentCount: 0 };
        }

        const startIndex = Math.max(0, Number(opts.startIndex) || 0);
        if (startIndex >= validItems.length) {
          return { completed: true, sentCount: validItems.length };
        }

        let sentCount = startIndex;
        let firstSentDone = startIndex > 0;

        for (let i = startIndex; i < validItems.length; i++) {
          if (!state.isRunning) {
            return { completed: false, sentCount };
          }

          // 发送每条前核验：风控弹窗、当前窗口是否被用户切走、对方是否刚发了拒绝消息
          const risk = Core.detectRiskOrLimitModal();
          if (risk.hit) {
            Core._stopWithAlert(risk.message, "error");
            return { completed: false, sentCount };
          }

          if (opts.expectedHrName) {
            const rightHeader = Core.getRightPaneHeaderInfo();
            const exp = opts.expectedHrName.toLowerCase();
            const curName = (rightHeader.hrName || "").toLowerCase();
            const curRaw = (rightHeader.rawHeaderText || "").toLowerCase();
            const stillMatched =
              !curName ||
              curName === exp ||
              curName.includes(exp) ||
              exp.includes(curName) ||
              (curRaw && curRaw.includes(exp));
            if (!stillMatched) {
              Core.log(
                `检测到当前聊天窗口已切换为 ${rightHeader.hrName}，中止向 ${opts.expectedHrName} 发送剩余自我介绍`,
                "warn"
              );
              return { completed: false, sentCount };
            }
          }

          if (state.settings.autoSkipRejected) {
            const liveSnap = this.collectConversationSnapshot(context);
            const liveReject = ChatIntentAnalyzer.analyzeRejection({
              recentFriendMessages: liveSnap.recentFriendMessages,
              friendMessages: liveSnap.hasNewPositionDivider
                ? liveSnap.postNewFriendMessages
                : liveSnap.friendMessages,
              systemMessages: liveSnap.hasNewPositionDivider
                ? liveSnap.postNewSystemMessages
                : liveSnap.systemMessages,
            });
            if (liveReject.rejected) {
              if (opts.sessionKey) {
                ChatSessionManager.markRejected(
                  opts.sessionKey,
                  liveReject.reason,
                  liveSnap.lastFriendSig
                );
              }
              Core.log(
                `发送前检测到对方刚拒绝（${liveReject.reason}），立刻停止发送后续消息`,
                "warn"
              );
              return { completed: false, sentCount, abortedByRejection: true };
            }
          }

          let content = validItems[i];

          // 仅微调实际发送的第一条打招呼语；未配置 token 或失败自动静默回退原文
          if (
            !firstSentDone &&
            state.settings.aiGreetingEnabled &&
            context.jd &&
            (localStorage.getItem("sparkAuthToken") || "").trim()
          ) {
            const tailored = await this.tailorGreetingWithAI(content, context);
            if (tailored) {
              content = tailored;
              Core.log(`AI已按JD微调打招呼语：${content.slice(0, 40)}...`);
            }
          }
          firstSentDone = true;

          Core.log(`发送附带自我介绍：第 ${i + 1}/${validItems.length} 条`);
          const ok = await this.sendCustomReply(content, { maxRetries: 1 });
          if (!ok) {
            Core.log(
              `第 ${i + 1}/${validItems.length} 条自我介绍发送失败，保留进度（已发 ${sentCount} 条）等待后续断点续发`,
              "warn"
            );
            return { completed: false, sentCount };
          }

          sentCount = i + 1;
          if (opts.sessionKey) {
            ChatSessionManager.markIntroProgress(opts.sessionKey, sentCount);
          }

          if (i < validItems.length - 1) {
            const speedProfile = Core.getChatSpeedProfile();
            if (state.settings.chatSpeedMode === "fast") {
              await Core.delay(speedProfile.betweenGreetingsMs);
            } else {
              await Core.humanDelay(speedProfile.betweenGreetingsMs);
            }
          }
        }

        // 事务提交收尾（Commit Barrier）：所有自定义条全部确认上屏后留短缓冲，确保末条请求完整送达再允许切换下一会话
        if (sentCount > startIndex && state.isRunning) {
          const commitSettleMs = Core.getChatSpeedProfile().txCommitSettleMs || 180;
          await Core.delay(commitSettleMs);
        }

        return { completed: sentCount >= validItems.length, sentCount };
      } catch (error) {
        Core.log(`发送自我介绍出错: ${error.message}`, "error");
        return { completed: false, sentCount: 0 };
      }
    }

    static _findMatchingResume(resumeItems, positionName) {
      try {
        const positionNameLower = String(positionName || "").toLowerCase();
        if (!positionNameLower) return null;
        const twoCharKeywords = Core.extractTwoCharKeywords(positionNameLower);

        for (const keyword of twoCharKeywords) {
          for (const item of resumeItems) {
            const resumeNameElement =
              item.querySelector(".resume-name") ||
              item.querySelector("[class*='name']") ||
              item;
            if (!resumeNameElement) continue;

            const resumeName = (resumeNameElement.textContent || "")
              .trim()
              .toLowerCase();

            if (resumeName.includes(keyword)) {
              const resumeNameText = (resumeNameElement.textContent || "").trim();
              Core.log(`智能匹配附件简历: "${resumeNameText}"（依据: "${keyword}"）`);
              return item;
            }
          }
        }

        return null;
      } catch (error) {
        Core.log(`简历匹配出错: ${error.message}`);
        return null;
      }
    }

    static async sendResume(positionNameHint = "") {
      try {
        const resumeBtn = await Core.waitForElement(() => {
          const candidates = [
            ...document.querySelectorAll(".toolbar-btn, .btn-resume, [class*='toolbar'] span, [class*='toolbar'] a"),
          ];
          return candidates.find((el) => {
            const text = (el.textContent || "").trim();
            return text === "发简历" || text === "发送简历";
          });
        }, 3000);

        if (!resumeBtn) {
          Core.log("无法发送简历，未找到「发简历」按钮", "warn");
          return false;
        }

        if (
          resumeBtn.classList.contains("unable") ||
          resumeBtn.classList.contains("disabled") ||
          resumeBtn.closest(".unable, .disabled") ||
          resumeBtn.disabled
        ) {
          Core.log("当前「发简历」按钮不可用（对方可能尚未回复或权限受限），暂不标记已发", "warn");
          return false;
        }

        const positionName = positionNameHint || Core.getPositionName() || "";

        // 记录发送前的我方消息/简历卡片快照，用于点击后校验是否真实落地（修复 P1-4）
        const beforeSnap = this.collectConversationSnapshot();
        const beforeMyCount = beforeSnap.myselfMessages.length;
        const beforeHasCard = beforeSnap.hasMyselfResumeCard;

        const verifyResumeLanded = async (dialogEl = null) => {
          const checkStart = Date.now();
          while (Date.now() - checkStart < 1500) {
            await Core.delay(180);
            if (Core.detectRiskOrLimitModal().hit) {
              return false;
            }
            const curSnap = this.collectConversationSnapshot();
            if (
              curSnap.hasMyselfResumeCard && !beforeHasCard ||
              curSnap.myselfMessages.length > beforeMyCount ||
              ChatIntentAnalyzer.detectAlreadySentResume(curSnap)
            ) {
              return true;
            }
            if (dialogEl && !Core._isElementVisible(dialogEl) && Date.now() - checkStart >= 450) {
              return true;
            }
          }
          // 若聊天容器在当前 DOM 不可读且无风控弹窗，保底认为点击已生效
          return !this.getChatListContainer() && !Core.detectRiskOrLimitModal().hit;
        };

        await Core.simulateClick(resumeBtn);
        await Core.humanDelay(Math.max(500, (state.settings.actionDelays.click || 130) * 3));

        // 1. 单份附件简历直接确认弹窗
        const confirmDialog = await Core.waitForElement(
          ".panel-resume.sentence-popover, .panel-resume, .resume-confirm-dialog",
          1200
        );
        if (confirmDialog && !confirmDialog.querySelector("ul.resume-list")) {
          const confirmBtn = confirmDialog.querySelector(
            ".btn-sure-v2, .btn-confirm, button[class*='sure']"
          );
          if (confirmBtn) {
            Core.log("检测到单份附件简历确认框，点击确认发送");
            await Core.simulateClick(confirmBtn);
            return await verifyResumeLanded(confirmDialog);
          }
        }

        // 2. 多份附件简历列表弹窗
        const resumeList = await Core.waitForElement(
          "ul.resume-list, .resume-list",
          2500
        );
        if (!resumeList) {
          Core.log("未找到附件简历列表弹窗", "warn");
          return false;
        }

        const resumeItems = Array.from(
          resumeList.querySelectorAll("li.list-item, li")
        );
        if (resumeItems.length === 0) {
          Core.log("附件简历列表为空", "warn");
          return false;
        }

        let selectedResumeItem = null;
        if (positionName) {
          selectedResumeItem = this._findMatchingResume(
            resumeItems,
            positionName
          );
        }

        if (!selectedResumeItem) {
          selectedResumeItem = resumeItems[0];
          const resumeName = (
            selectedResumeItem.querySelector(".resume-name")?.textContent ||
            selectedResumeItem.textContent ||
            "默认简历"
          ).trim();
          Core.log(`未匹配到特定关键词，使用第一份附件简历: "${resumeName}"`);
        }

        await Core.simulateClick(selectedResumeItem);
        await Core.humanDelay(450);

        const sendBtn = await Core.waitForElement(
          "button.btn-v2.btn-sure-v2.btn-confirm, .panel-resume .btn-sure-v2, .dialog-wrap .btn-sure-v2",
          2500
        );
        if (!sendBtn) {
          Core.log("未找到附件简历确认发送按钮", "warn");
          return false;
        }

        if (sendBtn.disabled || sendBtn.classList.contains("disabled")) {
          Core.log("附件简历发送按钮不可用，可能简历未正确选中", "warn");
          return false;
        }

        await Core.simulateClick(sendBtn);
        return await verifyResumeLanded(resumeList.closest(".panel-resume, .dialog-wrap") || resumeList);
      } catch (error) {
        Core.log(`发送简历出错: ${error.message}`, "error");
        return false;
      }
    }

    static selectImageResume(positionName = "") {
      try {
        const list = Array.isArray(state.settings.imageResumes)
          ? state.settings.imageResumes
          : [];
        if (list.length === 0) return null;
        if (list.length === 1) return list[0];

        const positionNameLower = String(positionName || "").toLowerCase();
        if (!positionNameLower) return list[0];

        const twoCharKeywords = Core.extractTwoCharKeywords(positionNameLower);

        for (const keyword of twoCharKeywords) {
          for (const resume of list) {
            const resumeNameLower = String(resume?.path || "").toLowerCase();
            if (resumeNameLower.includes(keyword)) {
              Core.log(`智能匹配图片简历: "${resume.path}"（依据: "${keyword}"）`);
              return resume;
            }
          }
        }

        return list[0];
      } catch (error) {
        Core.log(`选择图片简历出错: ${error.message}`);
        return (state.settings.imageResumes && state.settings.imageResumes[0]) || null;
      }
    }

    static async sendImageResume(positionNameHint = "") {
      try {
        if (
          !state.settings.useAutoSendImageResume ||
          !state.settings.imageResumes ||
          state.settings.imageResumes.length === 0
        ) {
          return false;
        }

        const positionName = positionNameHint || Core.getPositionName() || "";
        const selectedResume = this.selectImageResume(positionName);

        if (!selectedResume || !selectedResume.data) {
          Core.log("没有可发送的图片简历数据", "warn");
          return false;
        }

        const imageSendBtn = await Core.waitForElement(
          '.toolbar-btn-content.icon.btn-sendimg input[type="file"], .btn-sendimg input[type="file"]',
          3000
        );
        if (!imageSendBtn) {
          Core.log("未找到图片发送按钮", "warn");
          return false;
        }

        const dataParts = String(selectedResume.data).split(",");
        if (dataParts.length < 2) {
          Core.log("图片简历数据格式异常", "warn");
          return false;
        }

        const mimeMatch = dataParts[0].match(/data:([^;]+);/);
        const mimeType =
          (mimeMatch && mimeMatch[1]) ||
          (String(selectedResume.path || "").toLowerCase().endsWith(".png")
            ? "image/png"
            : "image/jpeg");

        const byteCharacters = atob(dataParts[1]);
        const byteNumbers = new Array(byteCharacters.length);
        for (let i = 0; i < byteCharacters.length; i++) {
          byteNumbers[i] = byteCharacters.charCodeAt(i);
        }
        const byteArray = new Uint8Array(byteNumbers);
        const blob = new Blob([byteArray], { type: mimeType });

        const file = new File([blob], selectedResume.path || "resume.jpg", {
          type: mimeType,
          lastModified: Date.now(),
        });

        const dataTransfer = new DataTransfer();
        dataTransfer.items.add(file);

        imageSendBtn.files = dataTransfer.files;

        const event = new Event("change", { bubbles: true });
        imageSendBtn.dispatchEvent(event);
        await Core.humanDelay(500);
        return true;
      } catch (error) {
        Core.log(`发送图片简历出错: ${error.message}`, "error");
        return false;
      }
    }
  }

  const UI = {
    PAGE_TYPES: {
      JOB_LIST: "jobList",
      CHAT: "chat",
    },

    currentPageType: null,
    _cityDrawerOpen: false,
    _citySearchQuery: "",
    _cardClickBound: false,
    _autoSaveDebounced: null,

    init() {
      this.currentPageType = location.pathname.includes("/chat")
        ? this.PAGE_TYPES.CHAT
        : this.PAGE_TYPES.JOB_LIST;
      this._autoSaveDebounced = DOMUtils.debounce(() => {
        StatePersistence.saveState();
      }, 250);
      this._applyTheme();
      this._injectStyles();
      this.createControlPanel();
      this.createMiniIcon();
      this.syncStateToMainUI();
      this.updateStatusBar();
      this.updateControlButtonState();
      this.setupJobCardClickListener();
    },

    notify(message, type = "success") {
      if (typeof showNotification === "function") {
        showNotification(message, type);
      }
    },

    _injectStyles() {
      if (document.getElementById("boss-helper-personal-styles")) return;
      const style = document.createElement("style");
      style.id = "boss-helper-personal-styles";
      style.textContent = `
        #boss-pro-panel, #boss-pro-panel * {
          box-sizing: border-box;
        }
        #boss-pro-panel {
          font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
          color: #1f2937;
          backdrop-filter: blur(12px);
          -webkit-backdrop-filter: blur(12px);
        }
        #boss-pro-panel .bh-scroll-body {
          overflow-y: auto;
          overflow-x: hidden;
          padding: 0 2px 4px;
          flex: 1;
          min-height: 0;
          scrollbar-width: thin;
          scrollbar-color: rgba(var(--primary-rgb), 0.35) transparent;
        }
        #boss-pro-panel .bh-scroll-body::-webkit-scrollbar,
        #boss-pro-panel #pro-log::-webkit-scrollbar,
        #boss-pro-panel #pro-comments::-webkit-scrollbar,
        #boss-pro-panel .bh-city-drawer::-webkit-scrollbar {
          width: 5px;
        }
        #boss-pro-panel .bh-scroll-body::-webkit-scrollbar-thumb,
        #boss-pro-panel #pro-log::-webkit-scrollbar-thumb,
        #boss-pro-panel #pro-comments::-webkit-scrollbar-thumb,
        #boss-pro-panel .bh-city-drawer::-webkit-scrollbar-thumb {
          background: rgba(var(--primary-rgb), 0.32);
          border-radius: 999px;
        }
        #boss-pro-panel .bh-card {
          background: #f8fafc;
          border: 1px solid #e2e8f0;
          border-radius: 11px;
          padding: 10px 11px;
          margin-bottom: 10px;
        }
        #boss-pro-panel .bh-section-head {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 6px;
          margin-bottom: 7px;
        }
        #boss-pro-panel .bh-section-title {
          font-size: 12px;
          font-weight: 600;
          color: #334155;
          letter-spacing: 0.2px;
        }
        #boss-pro-panel .bh-row {
          display: flex;
          align-items: center;
          gap: 7px;
          margin-bottom: 7px;
        }
        #boss-pro-panel .bh-row:last-child {
          margin-bottom: 0;
        }
        #boss-pro-panel .bh-input,
        #boss-pro-panel .bh-select {
          width: 100%;
          height: 32px;
          padding: 0 9px;
          border-radius: 8px;
          border: 1px solid #cbd5e1;
          background: #ffffff;
          color: #1e293b;
          font-size: 12.5px;
          outline: none;
          transition: border-color 0.18s ease, box-shadow 0.18s ease;
        }
        #boss-pro-panel .bh-input:focus,
        #boss-pro-panel .bh-select:focus {
          border-color: var(--primary-color);
          box-shadow: 0 0 0 2.5px rgba(var(--primary-rgb), 0.14);
        }
        #boss-pro-panel .bh-input::placeholder {
          color: #94a3b8;
        }
        #boss-pro-panel .bh-chip-row {
          display: flex;
          flex-wrap: wrap;
          gap: 5px;
        }
        #boss-pro-panel .bh-city-chip {
          border: 1px solid #cbd5e1;
          background: #ffffff;
          color: #334155;
          border-radius: 999px;
          padding: 3px 10px;
          font-size: 12px;
          line-height: 1.4;
          cursor: pointer;
          transition: all 0.15s ease;
          user-select: none;
        }
        #boss-pro-panel .bh-city-chip:hover {
          border-color: var(--primary-color);
          color: var(--primary-color);
        }
        #boss-pro-panel .bh-city-chip.active {
          background: var(--primary-color);
          border-color: var(--primary-color);
          color: #ffffff;
          font-weight: 500;
          box-shadow: 0 2px 6px rgba(var(--primary-rgb), 0.28);
        }
        #boss-pro-panel .bh-mini-link {
          border: none;
          background: transparent;
          color: var(--primary-color);
          font-size: 11.5px;
          font-weight: 500;
          cursor: pointer;
          padding: 2px 6px;
          border-radius: 6px;
          transition: background 0.15s ease;
        }
        #boss-pro-panel .bh-mini-link:hover {
          background: rgba(var(--primary-rgb), 0.1);
        }
        #boss-pro-panel .bh-mini-link.danger {
          color: #ef4444;
        }
        #boss-pro-panel .bh-mini-link.danger:hover {
          background: rgba(239, 68, 68, 0.1);
        }
        #boss-pro-panel .bh-city-drawer {
          margin-top: 8px;
          padding: 9px;
          background: #ffffff;
          border: 1px solid #dbe4f0;
          border-radius: 9px;
          max-height: 195px;
          overflow-y: auto;
          box-shadow: inset 0 1px 2px rgba(15, 23, 42, 0.03);
        }
        #boss-pro-panel .bh-city-group-label {
          font-size: 11px;
          color: #64748b;
          font-weight: 600;
          margin: 8px 0 5px;
        }
        #boss-pro-panel .bh-city-group-label:first-of-type {
          margin-top: 6px;
        }
        #boss-pro-panel .bh-selected-tags {
          display: flex;
          flex-wrap: wrap;
          gap: 5px;
          margin-top: 7px;
          min-height: 22px;
          align-items: center;
        }
        #boss-pro-panel .bh-selected-tag {
          display: inline-flex;
          align-items: center;
          gap: 4px;
          padding: 2px 7px;
          border-radius: 6px;
          background: rgba(var(--primary-rgb), 0.11);
          color: var(--primary-color);
          font-size: 11.5px;
          font-weight: 500;
        }
        #boss-pro-panel .bh-selected-tag button {
          border: none;
          background: transparent;
          color: inherit;
          cursor: pointer;
          padding: 0;
          font-size: 13px;
          line-height: 1;
          opacity: 0.75;
        }
        #boss-pro-panel .bh-selected-tag button:hover {
          opacity: 1;
        }
        #boss-pro-panel .bh-check-row {
          display: flex;
          flex-wrap: wrap;
          gap: 10px;
          margin-top: 7px;
        }
        #boss-pro-panel .bh-check-label {
          display: inline-flex;
          align-items: center;
          gap: 5px;
          font-size: 11.5px;
          color: #475569;
          cursor: pointer;
          user-select: none;
        }
        #boss-pro-panel .bh-check-label input[type="checkbox"] {
          accent-color: var(--primary-color);
          width: 13.5px;
          height: 13.5px;
          margin: 0;
          cursor: pointer;
        }
        #boss-pro-panel .bh-status-bar {
          display: flex;
          align-items: center;
          justify-content: space-between;
          padding: 7px 11px;
          margin-bottom: 10px;
          border-radius: 9px;
          background: #f1f5f9;
          border: 1px solid #e2e8f0;
          font-size: 11.5px;
          color: #475569;
        }
        #boss-pro-panel .bh-status-dot {
          display: inline-block;
          width: 7px;
          height: 7px;
          border-radius: 50%;
          background: #94a3b8;
          margin-right: 6px;
          vertical-align: middle;
        }
        #boss-pro-panel .bh-status-dot.running {
          background: #10b981;
          box-shadow: 0 0 0 3px rgba(16, 185, 129, 0.22);
          animation: bhPulse 1.6s infinite;
        }
        #boss-pro-panel .bh-tab-bar {
          display: flex;
          align-items: center;
          justify-content: space-between;
          margin-bottom: 6px;
          gap: 6px;
        }
        #boss-pro-panel .bh-tabs {
          display: inline-flex;
          background: #e2e8f0;
          padding: 2px;
          border-radius: 8px;
          gap: 2px;
        }
        #boss-pro-panel .bh-tab-btn {
          border: none;
          background: transparent;
          color: #475569;
          font-size: 12px;
          font-weight: 500;
          padding: 4px 11px;
          border-radius: 6px;
          cursor: pointer;
          transition: all 0.15s ease;
        }
        #boss-pro-panel .bh-tab-btn.active {
          background: #ffffff;
          color: var(--primary-color);
          box-shadow: 0 1px 3px rgba(15, 23, 42, 0.08);
          font-weight: 600;
        }
        #boss-pro-panel .bh-log-box {
          height: 175px;
          overflow-y: auto;
          background: #f8fafc;
          border: 1px solid #e2e8f0;
          border-radius: 10px;
          padding: 8px 10px;
          font-size: 12px;
          line-height: 1.55;
          color: #334155;
          user-select: text;
        }
        #boss-pro-panel .bh-log-box .log-item {
          padding: 2px 0;
          border-bottom: 1px dashed rgba(148, 163, 184, 0.2);
          word-break: break-word;
        }
        #boss-pro-panel .bh-log-box .log-item:last-child {
          border-bottom: none;
        }
        #boss-pro-panel .bh-log-box .log-item.log-warn {
          color: #b45309;
          font-weight: 500;
        }
        #boss-pro-panel .bh-log-box .log-item.log-error {
          color: #dc2626;
          font-weight: 600;
        }
        #boss-pro-panel .bh-log-box .log-item.log-success {
          color: #047857;
        }
        @keyframes bhPulse {
          0%, 100% { opacity: 1; transform: scale(1); }
          50% { opacity: 0.65; transform: scale(1.18); }
        }
      `;
      document.head.appendChild(style);
    },

    setupJobCardClickListener() {
      if (this._cardClickBound) return;
      this._cardClickBound = true;
      document.addEventListener("click", (e) => {
        if (this.currentPageType !== this.PAGE_TYPES.JOB_LIST) return;
        const jobCard = e.target.closest("li.job-card-box");
        if (
          jobCard &&
          !state.isRunning &&
          state.ui.activePanelTab === "comments"
        ) {
          setTimeout(() => {
            Core.loadAndDisplayComments();
          }, 450);
        }
      });
    },

    createControlPanel() {
      const existing = document.getElementById("boss-pro-panel");
      if (existing) existing.remove();

      elements.panel = this._createPanel();

      const header = this._createHeader();
      elements.statusBar = this._createStatusBar();

      const scrollBody = document.createElement("div");
      scrollBody.className = "bh-scroll-body";

      const controls = this._createPageControls();
      const logSection = this._createLogAndCommentsSection();
      scrollBody.append(controls, logSection);

      const footer = this._createFooter();

      elements.panel.append(header, elements.statusBar, scrollBody, footer);
      document.body.appendChild(elements.panel);
      this._makeDraggable(elements.panel);
    },

    _applyTheme() {
      CONFIG.COLORS =
        this.currentPageType === this.PAGE_TYPES.JOB_LIST
          ? this.THEMES.JOB_LIST
          : this.THEMES.CHAT;

      document.documentElement.style.setProperty(
        "--primary-color",
        CONFIG.COLORS.primary
      );
      document.documentElement.style.setProperty(
        "--secondary-color",
        CONFIG.COLORS.secondary
      );
      document.documentElement.style.setProperty(
        "--accent-color",
        CONFIG.COLORS.accent
      );
      document.documentElement.style.setProperty(
        "--neutral-color",
        CONFIG.COLORS.neutral
      );
    },

    THEMES: {
      JOB_LIST: {
        primary: "#2563eb",
        secondary: "#f8fafc",
        accent: "#e8f0fe",
        neutral: "#64748b",
      },
      CHAT: {
        primary: "#059669",
        secondary: "#f0fdf4",
        accent: "#dcfce7",
        neutral: "#64748b",
      },
    },

    _createPanel() {
      const panel = document.createElement("div");
      panel.id = "boss-pro-panel";
      panel.className =
        this.currentPageType === this.PAGE_TYPES.JOB_LIST
          ? "boss-joblist-panel"
          : "boss-chat-panel";

      panel.style.cssText = `
        position: fixed;
        top: 28px;
        right: 22px;
        width: clamp(340px, 88vw, 415px);
        max-height: 88vh;
        border-radius: 14px;
        padding: 12px 13px 10px;
        z-index: 2147483646;
        display: flex;
        flex-direction: column;
        background: rgba(255, 255, 255, 0.97);
        box-shadow: 0 14px 36px rgba(15, 23, 42, 0.14), 0 2px 8px rgba(var(--primary-rgb), 0.1);
        border: 1px solid rgba(203, 213, 225, 0.85);
        transition: opacity 0.22s ease, transform 0.22s ease;
        cursor: default;
      `;

      const rgbColor = this._hexToRgb(CONFIG.COLORS.primary);
      document.documentElement.style.setProperty("--primary-rgb", rgbColor);

      return panel;
    },

    _createHeader() {
      const header = document.createElement("div");
      header.className =
        this.currentPageType === this.PAGE_TYPES.JOB_LIST
          ? "boss-header"
          : "boss-chat-header";

      header.style.cssText = `
        display: flex;
        justify-content: space-between;
        align-items: center;
        padding: 0 2px 10px;
        margin-bottom: 9px;
        border-bottom: 1px solid #e2e8f0;
        user-select: none;
      `;

      const title = this._createTitle();

      const buttonContainer = document.createElement("div");
      buttonContainer.style.cssText = "display: flex; gap: 6px; align-items: center;";

      const deliveredBtn = this._createIconButton(
        "📋",
        () => showDeliveredRecordsDialog(),
        "已投递记录"
      );
      const chatSessionsBtn =
        this.currentPageType === this.PAGE_TYPES.CHAT
          ? this._createIconButton(
              "🏷",
              () => showChatSessionsDialog(),
              "聊天会话标记管理（已发介绍/已发简历/已拒绝）"
            )
          : null;
      const settingsBtn = this._createIconButton(
        "⚙",
        () => showSettingsDialog(),
        "偏好设置"
      );
      const closeBtn = this._createIconButton(
        "─",
        () => this.minimizePanel(),
        "最小化面板"
      );

      if (chatSessionsBtn) {
        buttonContainer.append(chatSessionsBtn, deliveredBtn, settingsBtn, closeBtn);
      } else {
        buttonContainer.append(deliveredBtn, settingsBtn, closeBtn);
      }
      header.append(title, buttonContainer);
      return header;
    },

    minimizePanel() {
      state.ui.isMinimized = true;
      if (elements.panel) {
        elements.panel.style.opacity = "0";
        elements.panel.style.transform = "scale(0.92)";
        setTimeout(() => {
          if (state.ui.isMinimized && elements.panel) {
            elements.panel.style.display = "none";
          }
        }, 200);
      }
      if (elements.miniIcon) {
        elements.miniIcon.style.display = "flex";
      }
    },

    restorePanel() {
      state.ui.isMinimized = false;
      if (elements.panel) {
        elements.panel.style.display = "flex";
        requestAnimationFrame(() => {
          if (elements.panel) {
            elements.panel.style.opacity = "1";
            elements.panel.style.transform = "scale(1)";
          }
        });
      }
      if (elements.miniIcon) {
        elements.miniIcon.style.display = "none";
      }
    },

    _createTitle() {
      const title = document.createElement("div");
      title.style.cssText = "display: flex; align-items: center; gap: 9px;";

      const customSvg = `
        <svg viewBox="0 0 1024 1024" xmlns="http://www.w3.org/2000/svg"
             style="width: 22px; height: 22px; fill: white;">
            <path d="M512 116.032a160 160 0 0 1 52.224 311.232v259.008c118.144-22.272 207.552-121.088 207.552-239.36 0-25.152 21.568-45.568 48.128-45.568 26.624 0 48.128 20.416 48.128 45.632 0 184.832-158.848 335.232-354.048 335.232S160 631.808 160 446.976c0-25.152 21.568-45.632 48.128-45.632 26.624 0 48.128 20.48 48.128 45.632 0 118.144 89.088 216.96 206.976 239.296V428.416A160.064 160.064 0 0 1 512 116.032z m0 96a64 64 0 1 0 0 128 64 64 0 0 0 0-128z" />
        </svg>
      `;

      const isJob = this.currentPageType === this.PAGE_TYPES.JOB_LIST;
      const mainTitle = isJob ? "BOSS海投助手" : "BOSS智能聊天";
      const subTitle = isJob ? "一线城市多选 · 精准薪资过滤" : "自动打招呼 · 简历投递";

      title.innerHTML = `
        <div style="
            width: 34px;
            height: 34px;
            background: linear-gradient(135deg, var(--primary-color), #60a5fa);
            border-radius: 9px;
            display: flex;
            justify-content: center;
            align-items: center;
            box-shadow: 0 3px 10px rgba(var(--primary-rgb), 0.28);
            flex-shrink: 0;
        ">${customSvg}</div>
        <div>
            <div style="display:flex;align-items:center;gap:6px;">
              <span style="color:#0f172a;font-weight:700;font-size:14.5px;letter-spacing:0.2px;">${mainTitle}</span>
              <span style="font-size:10.5px;font-weight:600;color:var(--primary-color);background:rgba(var(--primary-rgb),0.1);padding:1px 6px;border-radius:999px;">个人版</span>
            </div>
            <div style="font-size:11px;color:#64748b;margin-top:1px;">${subTitle}</div>
        </div>
      `;

      return title;
    },

    _createStatusBar() {
      const bar = document.createElement("div");
      bar.className = "bh-status-bar";
      bar.innerHTML = `
        <span class="bh-status-left"><span class="bh-status-dot"></span><span class="bh-status-text">待命</span></span>
        <span class="bh-status-right">今日 0 / 100</span>
      `;
      return bar;
    },

    updateStatusBar() {
      ensureDailyApplyCounterFresh();
      if (elements.statusBar) {
        const dot = elements.statusBar.querySelector(".bh-status-dot");
        const textEl = elements.statusBar.querySelector(".bh-status-text");
        const rightEl = elements.statusBar.querySelector(".bh-status-right");
        if (dot) dot.classList.toggle("running", Boolean(state.isRunning));
        if (this.currentPageType === this.PAGE_TYPES.CHAT) {
          if (textEl) {
            textEl.textContent = state.isRunning
              ? state.chatStats.currentAction || "运行中"
              : "待命";
          }
          if (rightEl) {
            const summary = ChatSessionManager.getSummaryCounts();
            rightEl.textContent = `已发模板 ${summary.introSent} · 简历 ${summary.resumeSent} · 已拒 ${summary.rejected}`;
          }
        } else {
          if (textEl) {
            textEl.textContent = state.isRunning ? "运行中" : "待命";
          }
          if (rightEl) {
            const limit = state.settings.dailyApplyLimit;
            const limitStr = limit > 0 ? String(limit) : "不限";
            const sessionStr =
              state.stats.sessionTotalMatched > 0
                ? ` · 本轮 ${state.currentIndex}/${state.stats.sessionTotalMatched}`
                : "";
            rightEl.textContent = `今日已投 ${state.stats.dailyApplyCount}/${limitStr}${sessionStr}`;
          }
        }
      }
      if (elements.miniIcon) {
        const miniDot = elements.miniIcon.querySelector(".bh-mini-dot");
        if (miniDot) {
          miniDot.style.background = state.isRunning ? "#10b981" : "#94a3b8";
        }
      }
    },

    updateControlButtonState() {
      if (!elements.controlBtn) return;
      if (this.currentPageType === this.PAGE_TYPES.JOB_LIST) {
        if (state.isRunning) {
          elements.controlBtn.textContent = "■ 停止海投";
          elements.controlBtn.style.background =
            "linear-gradient(135deg, #ef4444, #dc2626)";
        } else {
          elements.controlBtn.textContent = "▶ 启动海投";
          elements.controlBtn.style.background =
            "linear-gradient(135deg, #3b82f6, #2563eb)";
        }
      } else {
        if (state.isRunning) {
          elements.controlBtn.textContent = "■ 停止智能聊天";
          elements.controlBtn.style.background =
            "linear-gradient(135deg, #ef4444, #dc2626)";
        } else {
          elements.controlBtn.textContent = "▶ 开始智能聊天";
          elements.controlBtn.style.background =
            "linear-gradient(135deg, #10b981, #059669)";
        }
      }
      this.updateStatusBar();
    },

    _createPageControls() {
      if (this.currentPageType === this.PAGE_TYPES.JOB_LIST) {
        return this._createJobListControls();
      } else {
        return this._createChatControls();
      }
    },

    _createJobListControls() {
      const container = document.createElement("div");
      container.className = "boss-joblist-controls";
      container.style.marginBottom = "10px";

      const filterContainer = this._createFilterContainer();
      container.append(filterContainer);
      return container;
    },

    _createChatControls() {
      const container = document.createElement("div");
      container.className = "boss-chat-controls bh-card";

      const titleHead = document.createElement("div");
      titleHead.className = "bh-section-head";
      const titleSpan = document.createElement("span");
      titleSpan.className = "bh-section-title";
      titleSpan.textContent = "智能跟进与防重发策略";
      const manageMarksBtn = document.createElement("button");
      manageMarksBtn.type = "button";
      manageMarksBtn.className = "bh-mini-link";
      manageMarksBtn.textContent = "查看会话标记";
      manageMarksBtn.addEventListener("click", () => showChatSessionsDialog());
      titleHead.append(titleSpan, manageMarksBtn);

      const row1 = document.createElement("div");
      row1.className = "bh-row";

      const includeInput = document.createElement("input");
      includeInput.id = "communication-include";
      includeInput.className = "bh-input";
      includeInput.placeholder = "沟通岗位包含：如 技术,产品,开发";
      includeInput.style.flex = "1";

      const matchSelect = document.createElement("select");
      matchSelect.id = "communication-match-mode-selector";
      matchSelect.className = "bh-select";
      matchSelect.style.width = "92px";
      matchSelect.innerHTML = `
        <option value="${KEYWORD_MATCH_MODES.ANY}">任一包含</option>
        <option value="${KEYWORD_MATCH_MODES.ALL}">全部包含</option>
      `;

      row1.append(includeInput, matchSelect);

      const row2 = document.createElement("div");
      row2.className = "bh-row";
      const modeLabel = document.createElement("span");
      modeLabel.textContent = "跟进模式";
      modeLabel.style.cssText = "font-size: 12px; color: #475569; white-space: nowrap;";

      const modeSelect = document.createElement("select");
      modeSelect.id = "communication-mode-selector";
      modeSelect.className = "bh-select";
      modeSelect.innerHTML = `
        <option value="new-only">仅新消息（我先打招呼→补模板/跟回复）</option>
        <option value="auto">自动轮询（顺序巡检列表补模板/发简历）</option>
      `;
      row2.append(modeLabel, modeSelect);

      const row3 = document.createElement("div");
      row3.className = "bh-row";
      const speedLabel = document.createElement("span");
      speedLabel.textContent = "发送节奏";
      speedLabel.style.cssText = "font-size: 12px; color: #475569; white-space: nowrap;";

      const speedSelect = document.createElement("select");
      speedSelect.id = "chat-speed-mode-selector";
      speedSelect.className = "bh-select";
      speedSelect.innerHTML = `
        <option value="balanced">均衡（推荐 · 快速且稳健）</option>
        <option value="fast">极速（最小等待 · 适合批量跟进）</option>
        <option value="safe">防风控（较慢 · 高频海投护号）</option>
      `;
      speedSelect.value = state.settings.chatSpeedMode || "balanced";
      row3.append(speedLabel, speedSelect);

      const checksRow = document.createElement("div");
      checksRow.className = "bh-check-row";
      checksRow.style.marginTop = "6px";

      const makeCheck = (id, labelText, titleText, initialVal, onToggle) => {
        const lbl = document.createElement("label");
        lbl.className = "bh-check-label";
        lbl.title = titleText;
        const cb = document.createElement("input");
        cb.type = "checkbox";
        cb.id = id;
        cb.checked = Boolean(initialVal);
        cb.addEventListener("change", () => {
          onToggle(Boolean(cb.checked));
          saveSettings();
        });
        lbl.append(cb, document.createTextNode(labelText));
        return { lbl, cb };
      };

      const userInitCheck = makeCheck(
        "chat-only-user-initiated",
        "仅我先打招呼",
        "仅对我主动发第1条消息的会话补发模板，跳过HR主动搭讪",
        state.settings.onlyFollowUpUserInitiated,
        (v) => {
          state.settings.onlyFollowUpUserInitiated = v;
        }
      );
      const introOnceCheck = makeCheck(
        "chat-auto-send-intro",
        "模板仅发1次",
        "自动发出配置的多段自我介绍，每个会话仅发一次并永久打标",
        state.settings.autoSendIntro,
        (v) => {
          state.settings.autoSendIntro = v;
        }
      );
      const resumeOnReqCheck = makeCheck(
        "chat-auto-resume-on-request",
        "要简历自动发",
        "对方文字索要简历或发送求简历卡片时，自动发简历并标记不重发",
        state.settings.autoSendResumeOnRequest,
        (v) => {
          state.settings.autoSendResumeOnRequest = v;
        }
      );
      const skipRejectCheck = makeCheck(
        "chat-auto-skip-rejected",
        "拒绝自动静默",
        "识别到对方不合适/已招满/拒绝或系统关闭提示后，永久静默不发新消息",
        state.settings.autoSkipRejected,
        (v) => {
          state.settings.autoSkipRejected = v;
        }
      );

      checksRow.append(
        userInitCheck.lbl,
        introOnceCheck.lbl,
        resumeOnReqCheck.lbl,
        skipRejectCheck.lbl
      );

      elements.communicationIncludeInput = includeInput;
      elements.communicationModeSelector = modeSelect;
      elements.communicationMatchModeSelector = matchSelect;
      elements.chatSpeedModeSelector = speedSelect;
      elements.chatOnlyUserInitiatedCb = userInitCheck.cb;
      elements.chatAutoSendIntroCb = introOnceCheck.cb;
      elements.chatAutoResumeOnReqCb = resumeOnReqCheck.cb;
      elements.chatAutoSkipRejectedCb = skipRejectCheck.cb;

      modeSelect.addEventListener("change", (e) => {
        state.settings.communicationMode = e.target.value;
        saveSettings();
      });

      speedSelect.addEventListener("change", (e) => {
        state.settings.chatSpeedMode = CONFIG.CHAT.SPEED_PROFILES[e.target.value]
          ? e.target.value
          : "balanced";
        saveSettings();
      });

      includeInput.addEventListener("input", (e) => {
        state.settings.communicationIncludeKeywords = e.target.value;
        saveSettings();
      });

      matchSelect.addEventListener("change", (e) => {
        state.settings.communicationKeywordMatchMode = normalizeKeywordMatchMode(
          e.target.value
        );
        saveSettings();
      });

      elements.controlBtn = this._createTextButton(
        "▶ 开始智能聊天",
        "linear-gradient(135deg, #10b981, #059669)",
        () => toggleChatProcess()
      );
      elements.controlBtn.style.marginTop = "10px";

      container.append(titleHead, row1, row2, row3, checksRow, elements.controlBtn);
      return container;
    },

    _createFilterContainer() {
      const wrapper = document.createElement("div");

      // ---- 1. 职位关键词卡片 ----
      const keywordCard = document.createElement("div");
      keywordCard.className = "bh-card";
      keywordCard.innerHTML = `<div class="bh-section-head"><span class="bh-section-title">职位关键词</span></div>`;

      const incRow = document.createElement("div");
      incRow.className = "bh-row";

      const includeInput = document.createElement("input");
      includeInput.id = "include-filter";
      includeInput.className = "bh-input";
      includeInput.placeholder = "职位包含（逗号分隔）：如 前端,开发";
      includeInput.style.flex = "1";

      const includeModeSelect = document.createElement("select");
      includeModeSelect.id = "include-match-mode";
      includeModeSelect.className = "bh-select";
      includeModeSelect.style.width = "88px";
      includeModeSelect.title = "职位名关键词匹配方式";
      includeModeSelect.innerHTML = `
        <option value="${KEYWORD_MATCH_MODES.ANY}">任一</option>
        <option value="${KEYWORD_MATCH_MODES.ALL}">全部</option>
      `;
      incRow.append(includeInput, includeModeSelect);

      const excRow = document.createElement("div");
      excRow.className = "bh-row";
      const excludeInput = document.createElement("input");
      excludeInput.id = "exclude-filter";
      excludeInput.className = "bh-input";
      excludeInput.placeholder = "职位排除（逗号分隔）：如 销售,客服,外包";
      excRow.append(excludeInput);

      keywordCard.append(incRow, excRow);

      // ---- 2. 期望城市（多选 · 一线优先）卡片 ----
      const cityCard = document.createElement("div");
      cityCard.className = "bh-card";
      elements.citySelectorRoot = cityCard;

      // ---- 3. 期望薪资卡片 ----
      const salaryCard = document.createElement("div");
      salaryCard.className = "bh-card";
      salaryCard.innerHTML = `
        <div class="bh-section-head">
          <span class="bh-section-title">期望薪资（K/月）</span>
          <span style="font-size:11px;color:#64748b;">触及区间即匹配</span>
        </div>
      `;

      const salaryRow = document.createElement("div");
      salaryRow.className = "bh-row";

      const salaryMinInput = document.createElement("input");
      salaryMinInput.id = "salary-min-filter";
      salaryMinInput.type = "number";
      salaryMinInput.min = "0";
      salaryMinInput.step = "1";
      salaryMinInput.className = "bh-input";
      salaryMinInput.placeholder = "下限 如 8";
      salaryMinInput.style.flex = "1";

      const sepSpan = document.createElement("span");
      sepSpan.textContent = "~";
      sepSpan.style.cssText = "color:#64748b;font-weight:600;font-size:13px;";

      const salaryMaxInput = document.createElement("input");
      salaryMaxInput.id = "salary-max-filter";
      salaryMaxInput.type = "number";
      salaryMaxInput.min = "0";
      salaryMaxInput.step = "1";
      salaryMaxInput.className = "bh-input";
      salaryMaxInput.placeholder = "上限 如 12";
      salaryMaxInput.style.flex = "1";

      const unitSpan = document.createElement("span");
      unitSpan.textContent = "K";
      unitSpan.style.cssText = "color:#475569;font-weight:600;font-size:12.5px;";

      salaryRow.append(salaryMinInput, sepSpan, salaryMaxInput, unitSpan);

      const hardMaxRow = document.createElement("div");
      hardMaxRow.className = "bh-row";
      const hardMaxLabel = document.createElement("span");
      hardMaxLabel.textContent = "岗位最高不超过";
      hardMaxLabel.style.cssText =
        "font-size:12px;color:#475569;white-space:nowrap;";
      const salaryHardMaxInput = document.createElement("input");
      salaryHardMaxInput.id = "salary-hard-max-filter";
      salaryHardMaxInput.type = "number";
      salaryHardMaxInput.min = "0";
      salaryHardMaxInput.step = "1";
      salaryHardMaxInput.className = "bh-input";
      salaryHardMaxInput.placeholder = "顶薪封顶 如 20（留空不限）";
      salaryHardMaxInput.title =
        "硬性限制岗位标示的最高薪资：如填 20，则 12-30K / 20-40K / 40-70K 均跳过不投";
      salaryHardMaxInput.style.flex = "1";
      const hardMaxUnit = document.createElement("span");
      hardMaxUnit.textContent = "K";
      hardMaxUnit.style.cssText =
        "color:#475569;font-weight:600;font-size:12.5px;";
      hardMaxRow.append(hardMaxLabel, salaryHardMaxInput, hardMaxUnit);

      const salaryChecks = document.createElement("div");
      salaryChecks.className = "bh-check-row";

      const excludeFloorLabel = document.createElement("label");
      excludeFloorLabel.className = "bh-check-label";
      excludeFloorLabel.title =
        "例如期望 8~12K 时：接受 6-8K、10-15K，但排除底薪起步即 12K 的 12-18K / 20-40K / 40-70K";
      const excludeFloorCb = document.createElement("input");
      excludeFloorCb.type = "checkbox";
      excludeFloorCb.id = "salary-exclude-floor";
      excludeFloorLabel.append(
        excludeFloorCb,
        document.createTextNode("排除底薪≥上限")
      );

      const allowUnparsedLabel = document.createElement("label");
      allowUnparsedLabel.className = "bh-check-label";
      allowUnparsedLabel.title =
        "已自动解码 BOSS 加密字体薪资；勾选仅放行面议/日薪/无法识别岗位，取消则全部跳过";
      const allowUnparsedCb = document.createElement("input");
      allowUnparsedCb.type = "checkbox";
      allowUnparsedCb.id = "salary-allow-unparsed";
      allowUnparsedLabel.append(
        allowUnparsedCb,
        document.createTextNode("放行面议/未解析")
      );

      salaryChecks.append(excludeFloorLabel, allowUnparsedLabel);
      salaryCard.append(salaryRow, hardMaxRow, salaryChecks);

      // ---- 4. 防重复投递策略卡片 ----
      const dedupCard = document.createElement("div");
      dedupCard.className = "bh-card";

      const dedupHead = document.createElement("div");
      dedupHead.className = "bh-section-head";
      const dedupTitle = document.createElement("span");
      dedupTitle.className = "bh-section-title";
      dedupTitle.textContent = "防重复投递";
      const dedupRecordsLink = document.createElement("button");
      dedupRecordsLink.type = "button";
      dedupRecordsLink.className = "bh-mini-link";
      dedupRecordsLink.textContent = "已投记录";
      dedupRecordsLink.addEventListener("click", () => showDeliveredRecordsDialog());
      dedupHead.append(dedupTitle, dedupRecordsLink);

      const dedupModeRow = document.createElement("div");
      dedupModeRow.className = "bh-row";
      const dedupModeSelect = document.createElement("select");
      dedupModeSelect.id = "dedup-mode-filter";
      dedupModeSelect.className = "bh-select bh-dedup-mode-select";
      dedupModeSelect.style.flex = "1";
      dedupModeSelect.innerHTML = `
        <option value="${DEDUP_MODES.HR_JOB}">精准防重（推荐 · 同公司其他HR/新职位可投）</option>
        <option value="${DEDUP_MODES.COMPANY_HR}">同一HR只投1次（同公司其他HR可继续投）</option>
        <option value="${DEDUP_MODES.COMPANY_JOB}">同公司同岗位只投1次（该公司新开职位可投）</option>
        <option value="${DEDUP_MODES.COMPANY}">严格：同公司任意岗位不重投</option>
        <option value="${DEDUP_MODES.OFF}">不限制（仅按BOSS「立即沟通」判断）</option>
      `;
      dedupModeRow.append(dedupModeSelect);

      const dedupGuardRow = document.createElement("div");
      dedupGuardRow.className = "bh-row";
      dedupGuardRow.style.gap = "6px";

      const maxLabel = document.createElement("span");
      maxLabel.textContent = "同公司最多";
      maxLabel.style.cssText = "font-size:11.5px;color:#475569;white-space:nowrap;";

      const dedupCompanyMaxInput = document.createElement("input");
      dedupCompanyMaxInput.id = "dedup-company-max-filter";
      dedupCompanyMaxInput.type = "number";
      dedupCompanyMaxInput.min = "0";
      dedupCompanyMaxInput.max = "99";
      dedupCompanyMaxInput.step = "1";
      dedupCompanyMaxInput.className = "bh-input bh-dedup-max-input";
      dedupCompanyMaxInput.style.width = "50px";
      dedupCompanyMaxInput.style.textAlign = "center";
      dedupCompanyMaxInput.title = "同一家公司最多投递几次（防外包刷屏，填 0 表示不限）";

      const maxUnit = document.createElement("span");
      maxUnit.textContent = "次";
      maxUnit.style.cssText = "font-size:11.5px;color:#475569;white-space:nowrap;";

      const coolLabel = document.createElement("span");
      coolLabel.textContent = "· 冷却";
      coolLabel.style.cssText = "font-size:11.5px;color:#475569;white-space:nowrap;margin-left:2px;";

      const dedupCooldownInput = document.createElement("input");
      dedupCooldownInput.id = "dedup-cooldown-days-filter";
      dedupCooldownInput.type = "number";
      dedupCooldownInput.min = "0";
      dedupCooldownInput.max = "365";
      dedupCooldownInput.step = "1";
      dedupCooldownInput.className = "bh-input bh-dedup-cooldown-input";
      dedupCooldownInput.style.width = "52px";
      dedupCooldownInput.style.textAlign = "center";
      dedupCooldownInput.title = "超过该天数的旧记录自动解锁可重投（填 0 表示永久记住）";

      const coolUnit = document.createElement("span");
      coolUnit.textContent = "天(0不限)";
      coolUnit.style.cssText = "font-size:11.5px;color:#64748b;white-space:nowrap;";

      dedupGuardRow.append(
        maxLabel,
        dedupCompanyMaxInput,
        maxUnit,
        coolLabel,
        dedupCooldownInput,
        coolUnit
      );
      dedupCard.append(dedupHead, dedupModeRow, dedupGuardRow);

      // 绑定元素引用
      elements.includeInput = includeInput;
      elements.excludeInput = excludeInput;
      elements.includeMatchModeSelector = includeModeSelect;
      elements.salaryMinInput = salaryMinInput;
      elements.salaryMaxInput = salaryMaxInput;
      elements.salaryHardMaxInput = salaryHardMaxInput;
      elements.salaryExcludeFloorCheckbox = excludeFloorCb;
      elements.salaryAllowUnparsedCheckbox = allowUnparsedCb;
      elements.dedupModeSelector = dedupModeSelect;
      elements.dedupCompanyMaxInput = dedupCompanyMaxInput;
      elements.dedupCooldownDaysInput = dedupCooldownInput;

      // 实时同步状态并防抖持久化
      const syncKeywordAndSalary = () => {
        state.includeKeywords = parseKeywords(includeInput.value);
        state.excludeKeywords = parseKeywords(excludeInput.value);
        state.includeKeywordMatchMode = normalizeKeywordMatchMode(
          includeModeSelect.value
        );
        state.salaryMin = Math.max(0, parseFloat(salaryMinInput.value) || 0);
        state.salaryMax = Math.max(0, parseFloat(salaryMaxInput.value) || 0);
        state.salaryHardMax = Math.max(
          0,
          parseFloat(salaryHardMaxInput.value) || 0
        );
        state.salaryExcludeFloorAtMax = Boolean(excludeFloorCb.checked);
        state.salaryAllowUnparsed = Boolean(allowUnparsedCb.checked);
        this._autoSaveDebounced();
      };

      const syncDedupFromMain = () => {
        const mode = normalizeDedupMode(dedupModeSelect.value);
        const maxCnt = Math.max(0, parseInt(dedupCompanyMaxInput.value, 10) || 0);
        const coolDays = Math.max(0, parseInt(dedupCooldownInput.value, 10) || 0);
        settings.dedupMode = mode;
        settings.dedupCompanyMaxCount = maxCnt;
        settings.dedupCooldownDays = coolDays;
        settings.skipDelivered = mode !== DEDUP_MODES.OFF;
        saveSettings();
        syncDedupControlsUI();
      };

      includeInput.addEventListener("input", syncKeywordAndSalary);
      excludeInput.addEventListener("input", syncKeywordAndSalary);
      includeModeSelect.addEventListener("change", syncKeywordAndSalary);
      salaryMinInput.addEventListener("input", syncKeywordAndSalary);
      salaryMaxInput.addEventListener("input", syncKeywordAndSalary);
      salaryHardMaxInput.addEventListener("input", syncKeywordAndSalary);
      excludeFloorCb.addEventListener("change", syncKeywordAndSalary);
      allowUnparsedCb.addEventListener("change", syncKeywordAndSalary);
      dedupModeSelect.addEventListener("change", syncDedupFromMain);
      dedupCompanyMaxInput.addEventListener("input", syncDedupFromMain);
      dedupCooldownInput.addEventListener("input", syncDedupFromMain);

      // 渲染城市多选卡片内容
      this.renderCitySelector();

      elements.controlBtn = this._createTextButton(
        "▶ 启动海投",
        "linear-gradient(135deg, #3b82f6, #2563eb)",
        () => toggleProcess()
      );

      wrapper.append(
        keywordCard,
        cityCard,
        salaryCard,
        dedupCard,
        elements.controlBtn
      );
      return wrapper;
    },

    _toggleCity(cityName) {
      const normalized = String(cityName || "").trim();
      if (!normalized) return;
      const list = Array.isArray(state.locationKeywords)
        ? [...state.locationKeywords]
        : [];
      const idx = list.findIndex(
        (c) => c.toLowerCase() === normalized.toLowerCase()
      );
      if (idx >= 0) {
        list.splice(idx, 1);
      } else {
        list.push(normalized);
      }
      state.locationKeywords = list;
      state.locationKeywordMatchMode = KEYWORD_MATCH_MODES.ANY;
      StatePersistence.saveState();
      this.renderCitySelector();
    },

    _addCustomCity(rawInput) {
      const items = String(rawInput || "")
        .split(/[，,；;\s]+/)
        .map((s) => s.trim())
        .filter(Boolean);
      if (items.length === 0) return;
      const list = Array.isArray(state.locationKeywords)
        ? [...state.locationKeywords]
        : [];
      for (const item of items) {
        if (!list.some((c) => c.toLowerCase() === item.toLowerCase())) {
          list.push(item);
        }
      }
      state.locationKeywords = list;
      state.locationKeywordMatchMode = KEYWORD_MATCH_MODES.ANY;
      this._citySearchQuery = "";
      StatePersistence.saveState();
      this.renderCitySelector();
    },

    _toggleTier1All() {
      const tier1 = CONFIG.CITY_PRESETS.TIER1;
      const list = Array.isArray(state.locationKeywords)
        ? [...state.locationKeywords]
        : [];
      const allSelected = tier1.every((c) =>
        list.some((x) => x.toLowerCase() === c.toLowerCase())
      );
      if (allSelected) {
        state.locationKeywords = list.filter(
          (x) => !tier1.some((c) => c.toLowerCase() === x.toLowerCase())
        );
      } else {
        for (const c of tier1) {
          if (!list.some((x) => x.toLowerCase() === c.toLowerCase())) {
            list.push(c);
          }
        }
        state.locationKeywords = list;
      }
      state.locationKeywordMatchMode = KEYWORD_MATCH_MODES.ANY;
      StatePersistence.saveState();
      this.renderCitySelector();
    },

    renderCitySelector() {
      const root = elements.citySelectorRoot;
      if (!root) return;

      const selected = Array.isArray(state.locationKeywords)
        ? state.locationKeywords
        : [];
      const isSelected = (city) =>
        selected.some((c) => c.toLowerCase() === city.toLowerCase());
      const tier1All = CONFIG.CITY_PRESETS.TIER1.every(isSelected);

      root.innerHTML = "";

      // 头部行：标题 + 一线全选 + 更多城市展开 + 清空
      const head = document.createElement("div");
      head.className = "bh-section-head";

      const titleWrap = document.createElement("span");
      titleWrap.className = "bh-section-title";
      titleWrap.textContent =
        selected.length > 0 ? `期望城市（已选 ${selected.length}）` : "期望城市（多选）";

      const actions = document.createElement("div");
      actions.style.cssText = "display:flex;align-items:center;gap:2px;";

      const tier1Btn = document.createElement("button");
      tier1Btn.type = "button";
      tier1Btn.className = "bh-mini-link";
      tier1Btn.textContent = tier1All ? "取消一线" : "全选一线";
      tier1Btn.addEventListener("click", () => this._toggleTier1All());

      const moreBtn = document.createElement("button");
      moreBtn.type = "button";
      moreBtn.className = "bh-mini-link";
      moreBtn.textContent = this._cityDrawerOpen ? "收起 ▴" : "更多城市 ▾";
      moreBtn.addEventListener("click", () => {
        this._cityDrawerOpen = !this._cityDrawerOpen;
        this.renderCitySelector();
      });

      actions.append(tier1Btn, moreBtn);

      if (selected.length > 0) {
        const clearBtn = document.createElement("button");
        clearBtn.type = "button";
        clearBtn.className = "bh-mini-link danger";
        clearBtn.textContent = "清空";
        clearBtn.addEventListener("click", () => {
          state.locationKeywords = [];
          StatePersistence.saveState();
          this.renderCitySelector();
        });
        actions.append(clearBtn);
      }

      head.append(titleWrap, actions);
      root.append(head);

      // 一线城市快捷胶囊行
      const tier1Row = document.createElement("div");
      tier1Row.className = "bh-chip-row";
      CONFIG.CITY_PRESETS.TIER1.forEach((city) => {
        const chip = document.createElement("button");
        chip.type = "button";
        const active = isSelected(city);
        chip.className = "bh-city-chip" + (active ? " active" : "");
        chip.textContent = active ? `✓ ${city}` : city;
        chip.addEventListener("click", () => this._toggleCity(city));
        tier1Row.append(chip);
      });
      root.append(tier1Row);

      // 可折叠更多城市抽屉
      if (this._cityDrawerOpen) {
        const drawer = document.createElement("div");
        drawer.className = "bh-city-drawer";

        const searchRow = document.createElement("div");
        searchRow.className = "bh-row";
        searchRow.style.marginBottom = "4px";

        const searchInput = document.createElement("input");
        searchInput.type = "text";
        searchInput.className = "bh-input";
        searchInput.style.height = "28px";
        searchInput.style.fontSize = "12px";
        searchInput.placeholder = "搜索城市，或输区县/城市回车添加（如 浦东）";
        searchInput.value = this._citySearchQuery;

        const addBtn = document.createElement("button");
        addBtn.type = "button";
        addBtn.className = "bh-city-chip active";
        addBtn.style.whiteSpace = "nowrap";
        addBtn.style.padding = "3px 9px";
        addBtn.textContent = "+ 添加";
        addBtn.addEventListener("click", () => {
          this._addCustomCity(searchInput.value);
        });

        searchInput.addEventListener("keydown", (e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            this._addCustomCity(searchInput.value);
          }
        });

        searchRow.append(searchInput, addBtn);
        drawer.append(searchRow);

        const groupsContainer = document.createElement("div");
        const renderGroups = (query) => {
          const q = String(query || "").trim().toLowerCase();
          groupsContainer.innerHTML = "";
          const groups = [
            { label: "热门新一线", cities: CONFIG.CITY_PRESETS.NEW_TIER1 },
            { label: "其他热门城市", cities: CONFIG.CITY_PRESETS.OTHER_HOT },
          ];

          let matchedTotal = 0;
          groups.forEach((group) => {
            const filtered = q
              ? group.cities.filter((c) => c.toLowerCase().includes(q))
              : group.cities;
            if (filtered.length === 0) return;
            matchedTotal += filtered.length;

            const gLabel = document.createElement("div");
            gLabel.className = "bh-city-group-label";
            gLabel.textContent = group.label;

            const gRow = document.createElement("div");
            gRow.className = "bh-chip-row";
            filtered.forEach((city) => {
              const active = isSelected(city);
              const chip = document.createElement("button");
              chip.type = "button";
              chip.className = "bh-city-chip" + (active ? " active" : "");
              chip.textContent = active ? `✓ ${city}` : city;
              chip.addEventListener("click", () => this._toggleCity(city));
              gRow.append(chip);
            });

            groupsContainer.append(gLabel, gRow);
          });

          if (matchedTotal === 0 && q) {
            const tip = document.createElement("div");
            tip.style.cssText =
              "font-size:11.5px;color:#64748b;padding:6px 2px;";
            tip.textContent = `未在预设中找到「${query.trim()}」，点击右侧「+ 添加」或按回车直接作为自定义地点添加。`;
            groupsContainer.append(tip);
          }
        };

        searchInput.addEventListener("input", (e) => {
          this._citySearchQuery = e.target.value;
          renderGroups(this._citySearchQuery);
        });

        renderGroups(this._citySearchQuery);
        drawer.append(groupsContainer);
        root.append(drawer);
      }

      // 已选城市/自定义地点标签栏
      const tagsBar = document.createElement("div");
      tagsBar.className = "bh-selected-tags";
      elements.cityTagsContainer = tagsBar;

      if (selected.length === 0) {
        const emptyHint = document.createElement("span");
        emptyHint.style.cssText = "font-size:11.5px;color:#94a3b8;";
        emptyHint.textContent = "不限城市（点上方快捷勾选，或展开更多城市）";
        tagsBar.append(emptyHint);
      } else {
        selected.forEach((city) => {
          const tag = document.createElement("span");
          tag.className = "bh-selected-tag";
          tag.append(document.createTextNode(city));

          const rmBtn = document.createElement("button");
          rmBtn.type = "button";
          rmBtn.title = `移除 ${city}`;
          rmBtn.textContent = "×";
          rmBtn.addEventListener("click", () => this._toggleCity(city));
          tag.append(rmBtn);
          tagsBar.append(tag);
        });
      }

      root.append(tagsBar);
    },

    syncStateToMainUI() {
      if (elements.includeInput) {
        elements.includeInput.value = (state.includeKeywords || []).join(",");
      }
      if (elements.excludeInput) {
        elements.excludeInput.value = (state.excludeKeywords || []).join(",");
      }
      if (elements.includeMatchModeSelector) {
        elements.includeMatchModeSelector.value = normalizeKeywordMatchMode(
          state.includeKeywordMatchMode
        );
      }
      if (elements.salaryMinInput) {
        elements.salaryMinInput.value = state.salaryMin > 0 ? state.salaryMin : "";
      }
      if (elements.salaryMaxInput) {
        elements.salaryMaxInput.value = state.salaryMax > 0 ? state.salaryMax : "";
      }
      if (elements.salaryHardMaxInput) {
        elements.salaryHardMaxInput.value =
          state.salaryHardMax > 0 ? state.salaryHardMax : "";
      }
      if (elements.salaryExcludeFloorCheckbox) {
        elements.salaryExcludeFloorCheckbox.checked = Boolean(
          state.salaryExcludeFloorAtMax
        );
      }
      if (elements.salaryAllowUnparsedCheckbox) {
        elements.salaryAllowUnparsedCheckbox.checked = Boolean(
          state.salaryAllowUnparsed
        );
      }
      if (typeof syncDedupControlsUI === "function") {
        syncDedupControlsUI();
      }
      if (elements.citySelectorRoot) {
        this.renderCitySelector();
      }
      if (elements.communicationIncludeInput) {
        elements.communicationIncludeInput.value =
          settings.communicationIncludeKeywords || "";
      }
      if (elements.communicationModeSelector) {
        elements.communicationModeSelector.value =
          settings.communicationMode || "new-only";
      }
      if (elements.communicationMatchModeSelector) {
        elements.communicationMatchModeSelector.value = normalizeKeywordMatchMode(
          settings.communicationKeywordMatchMode
        );
      }
      if (elements.chatSpeedModeSelector) {
        elements.chatSpeedModeSelector.value =
          state.settings.chatSpeedMode || "balanced";
      }
      if (elements.chatOnlyUserInitiatedCb) {
        elements.chatOnlyUserInitiatedCb.checked = Boolean(
          settings.onlyFollowUpUserInitiated
        );
      }
      if (elements.chatAutoSendIntroCb) {
        elements.chatAutoSendIntroCb.checked = Boolean(settings.autoSendIntro);
      }
      if (elements.chatAutoResumeOnReqCb) {
        elements.chatAutoResumeOnReqCb.checked = Boolean(
          settings.autoSendResumeOnRequest
        );
      }
      if (elements.chatAutoSkipRejectedCb) {
        elements.chatAutoSkipRejectedCb.checked = Boolean(
          settings.autoSkipRejected
        );
      }
      this.updateStatusBar();
    },

    _createLogAndCommentsSection() {
      const section = document.createElement("div");

      const tabBar = document.createElement("div");
      tabBar.className = "bh-tab-bar";

      const tabs = document.createElement("div");
      tabs.className = "bh-tabs";

      const logTabBtn = document.createElement("button");
      logTabBtn.type = "button";
      logTabBtn.className = "bh-tab-btn active";
      logTabBtn.textContent = "运行日志";

      const commentsTabBtn = document.createElement("button");
      commentsTabBtn.type = "button";
      commentsTabBtn.className = "bh-tab-btn";
      commentsTabBtn.textContent = "公司评论";

      tabs.append(logTabBtn);
      if (this.currentPageType === this.PAGE_TYPES.JOB_LIST) {
        tabs.append(commentsTabBtn);
      }

      const rightActionBtn = document.createElement("button");
      rightActionBtn.type = "button";
      rightActionBtn.className = "bh-mini-link";
      rightActionBtn.textContent = "清空日志";

      tabBar.append(tabs, rightActionBtn);

      const logBox = document.createElement("div");
      logBox.id = "pro-log";
      logBox.className = "bh-log-box";

      const commentsBox = document.createElement("div");
      commentsBox.id = "pro-comments";
      commentsBox.className = "bh-log-box";
      commentsBox.style.display = "none";
      commentsBox.style.padding = "0";
      commentsBox.innerHTML =
        '<div style="padding:18px;text-align:center;color:#94a3b8;font-size:12px;">切换到此处查看当前选中公司的评论</div>';

      elements.log = logBox;
      elements.commentsView = commentsBox;
      elements.logTabBtn = logTabBtn;
      elements.commentsTabBtn = commentsTabBtn;

      const updateRightAction = () => {
        if (state.ui.activePanelTab === "comments") {
          rightActionBtn.textContent = "刷新评论";
        } else {
          rightActionBtn.textContent = "清空日志";
        }
      };

      rightActionBtn.addEventListener("click", () => {
        if (state.ui.activePanelTab === "comments") {
          Core.loadAndDisplayComments();
        } else {
          logBox.innerHTML = "";
        }
      });

      logTabBtn.addEventListener("click", () => {
        this.setActivePanelTab("log");
        updateRightAction();
      });

      commentsTabBtn.addEventListener("click", () => {
        this.setActivePanelTab("comments");
        updateRightAction();
        Core.loadAndDisplayComments();
      });

      section.append(tabBar, logBox, commentsBox);
      return section;
    },

    setActivePanelTab(tabName) {
      const target = tabName === "comments" ? "comments" : "log";
      state.ui.activePanelTab = target;
      state.comments.isCommentMode = target === "comments";

      if (elements.logTabBtn) {
        elements.logTabBtn.classList.toggle("active", target === "log");
      }
      if (elements.commentsTabBtn) {
        elements.commentsTabBtn.classList.toggle("active", target === "comments");
      }
      if (elements.log) {
        elements.log.style.display = target === "log" ? "block" : "none";
      }
      if (elements.commentsView) {
        elements.commentsView.style.display =
          target === "comments" ? "flex" : "none";
        if (target === "comments") {
          elements.commentsView.style.flexDirection = "column";
        }
      }
    },

    _createFooter() {
      const footer = document.createElement("div");
      footer.className =
        this.currentPageType === this.PAGE_TYPES.JOB_LIST
          ? "boss-joblist-footer"
          : "boss-chat-footer";

      footer.style.cssText = `
        text-align: center;
        font-size: 11px;
        color: #94a3b8;
        padding-top: 8px;
        margin-top: 8px;
        border-top: 1px solid #f1f5f9;
        user-select: none;
      `;
      footer.textContent = "BOSS海投助手 · 个人版";
      return footer;
    },

    _createTextButton(text, bgColor, onClick) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "boss-btn";
      btn.textContent = text;
      btn.style.cssText = `
        width: 100%;
        padding: 10px 16px;
        background: ${bgColor};
        color: #fff;
        border: none;
        border-radius: 10px;
        cursor: pointer;
        font-size: 14px;
        font-weight: 600;
        letter-spacing: 0.4px;
        transition: all 0.2s ease;
        display: flex;
        justify-content: center;
        align-items: center;
        box-shadow: 0 4px 12px rgba(var(--primary-rgb), 0.24);
      `;

      this._addButtonHoverEffects(btn);
      btn.addEventListener("click", onClick);

      return btn;
    },

    _createIconButton(icon, onClick, title) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "boss-icon-btn";
      btn.innerHTML = icon;
      btn.title = title;

      btn.style.cssText = `
        width: 30px;
        height: 30px;
        border-radius: 8px;
        border: 1px solid #e2e8f0;
        background: #f8fafc;
        cursor: pointer;
        font-size: 14px;
        transition: all 0.18s ease;
        display: flex;
        justify-content: center;
        align-items: center;
        color: #475569;
      `;

      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        onClick();
      });

      btn.addEventListener("mouseenter", () => {
        btn.style.backgroundColor = "var(--primary-color)";
        btn.style.borderColor = "var(--primary-color)";
        btn.style.color = "#ffffff";
      });

      btn.addEventListener("mouseleave", () => {
        btn.style.backgroundColor = "#f8fafc";
        btn.style.borderColor = "#e2e8f0";
        btn.style.color = "#475569";
      });

      return btn;
    },

    _addButtonHoverEffects(btn) {
      btn.addEventListener("mouseenter", () => {
        btn.style.filter = "brightness(1.06)";
        btn.style.transform = "translateY(-1px)";
      });

      btn.addEventListener("mouseleave", () => {
        btn.style.filter = "none";
        btn.style.transform = "translateY(0)";
      });
    },

    _makeDraggable(panel) {
      const header = panel.querySelector(".boss-header, .boss-chat-header");
      if (!header) return;

      header.style.cursor = "move";

      let isDragging = false;
      let startX = 0;
      let startY = 0;
      let initialX = 0;
      let initialY = 0;

      header.addEventListener("mousedown", (e) => {
        if (e.target.closest("button")) return;
        isDragging = true;
        startX = e.clientX;
        startY = e.clientY;
        const rect = panel.getBoundingClientRect();
        initialX = rect.left;
        initialY = rect.top;
        panel.style.transition = "none";
      });

      document.addEventListener("mousemove", (e) => {
        if (!isDragging) return;
        const dx = e.clientX - startX;
        const dy = e.clientY - startY;
        const maxLeft = Math.max(0, window.innerWidth - 120);
        const maxTop = Math.max(0, window.innerHeight - 60);
        const nextLeft = Math.min(maxLeft, Math.max(8, initialX + dx));
        const nextTop = Math.min(maxTop, Math.max(8, initialY + dy));

        panel.style.left = `${nextLeft}px`;
        panel.style.top = `${nextTop}px`;
        panel.style.right = "auto";
      });

      document.addEventListener("mouseup", () => {
        if (isDragging) {
          isDragging = false;
          panel.style.transition = "opacity 0.22s ease, transform 0.22s ease";
        }
      });
    },

    createMiniIcon() {
      const oldMini = document.getElementById("boss-mini-icon");
      if (oldMini) oldMini.remove();

      elements.miniIcon = document.createElement("div");
      elements.miniIcon.id = "boss-mini-icon";
      elements.miniIcon.title = "展开 BOSS海投助手";
      elements.miniIcon.style.cssText = `
        width: 44px;
        height: 44px;
        position: fixed;
        bottom: 32px;
        right: 28px;
        background: linear-gradient(135deg, var(--primary-color), #60a5fa);
        border-radius: 50%;
        box-shadow: 0 6px 18px rgba(var(--primary-rgb), 0.42);
        cursor: pointer;
        display: none;
        justify-content: center;
        align-items: center;
        color: #fff;
        z-index: 2147483647;
        transition: transform 0.2s ease, box-shadow 0.2s ease;
      `;

      const customSvg = `
        <svg viewBox="0 0 1024 1024" xmlns="http://www.w3.org/2000/svg"
             style="width: 24px; height: 24px; fill: white;">
            <path d="M512 116.032a160 160 0 0 1 52.224 311.232v259.008c118.144-22.272 207.552-121.088 207.552-239.36 0-25.152 21.568-45.568 48.128-45.568 26.624 0 48.128 20.416 48.128 45.632 0 184.832-158.848 335.232-354.048 335.232S160 631.808 160 446.976c0-25.152 21.568-45.632 48.128-45.632 26.624 0 48.128 20.48 48.128 45.632 0 118.144 89.088 216.96 206.976 239.296V428.416A160.064 160.064 0 0 1 512 116.032z m0 96a64 64 0 1 0 0 128 64 64 0 0 0 0-128z" />
        </svg>
        <span class="bh-mini-dot" style="
          position: absolute;
          right: 2px;
          bottom: 2px;
          width: 10px;
          height: 10px;
          border-radius: 50%;
          background: ${state.isRunning ? "#10b981" : "#94a3b8"};
          border: 2px solid #ffffff;
        "></span>
      `;

      elements.miniIcon.innerHTML = customSvg;

      elements.miniIcon.addEventListener("mouseenter", () => {
        elements.miniIcon.style.transform = "scale(1.08)";
        elements.miniIcon.style.boxShadow =
          "0 8px 22px rgba(var(--primary-rgb), 0.52)";
      });

      elements.miniIcon.addEventListener("mouseleave", () => {
        elements.miniIcon.style.transform = "scale(1)";
        elements.miniIcon.style.boxShadow =
          "0 6px 18px rgba(var(--primary-rgb), 0.42)";
      });

      elements.miniIcon.addEventListener("click", () => {
        this.restorePanel();
      });

      document.body.appendChild(elements.miniIcon);
    },

    _hexToRgb(hex) {
      hex = hex.replace("#", "");
      const r = parseInt(hex.substring(0, 2), 16);
      const g = parseInt(hex.substring(2, 4), 16);
      const b = parseInt(hex.substring(4, 6), 16);
      return `${r}, ${g}, ${b}`;
    },
  };

  // 统一引用 state.settings，彻底避免双份状态不同步
  const settings = state.settings;

  function saveSettings() {
    localStorage.setItem(
      "useAutoSendResume",
      Boolean(settings.useAutoSendResume).toString()
    );
    localStorage.setItem(
      "clickDelay",
      String(settings.actionDelays?.click ?? 130)
    );
    localStorage.setItem("aiRole", settings.ai?.role || "");
    localStorage.setItem("autoReply", Boolean(settings.autoReply).toString());
    localStorage.setItem(
      "aiGreetingEnabled",
      Boolean(settings.aiGreetingEnabled).toString()
    );
    const normalizedDedupMode = normalizeDedupMode(settings.dedupMode);
    settings.dedupMode = normalizedDedupMode;
    settings.skipDelivered = normalizedDedupMode !== DEDUP_MODES.OFF;
    localStorage.setItem("dedupMode", normalizedDedupMode);
    localStorage.setItem(
      "dedupCompanyMaxCount",
      String(Math.max(0, parseInt(settings.dedupCompanyMaxCount, 10) || 0))
    );
    localStorage.setItem(
      "dedupCooldownDays",
      String(Math.max(0, parseInt(settings.dedupCooldownDays, 10) || 0))
    );
    localStorage.setItem(
      "skipDelivered",
      Boolean(settings.skipDelivered).toString()
    );
    localStorage.setItem(
      "useAutoSendImageResume",
      Boolean(settings.useAutoSendImageResume).toString()
    );

    if (settings.imageResumes) {
      localStorage.setItem(
        "imageResumes",
        JSON.stringify(settings.imageResumes)
      );
    }

    if (settings.imageResumeData) {
      localStorage.setItem("imageResumeData", settings.imageResumeData);
    } else {
      localStorage.removeItem("imageResumeData");
    }

    localStorage.setItem(
      "recruiterActivityStatus",
      JSON.stringify(settings.recruiterActivityStatus || ["不限"])
    );
    localStorage.setItem(
      "excludeHeadhunters",
      Boolean(settings.excludeHeadhunters).toString()
    );
    localStorage.setItem(
      "communicationMode",
      settings.communicationMode || "new-only"
    );
    localStorage.setItem(
      "communicationIncludeKeywords",
      settings.communicationIncludeKeywords || ""
    );
    localStorage.setItem(
      "communicationKeywordMatchMode",
      normalizeKeywordMatchMode(settings.communicationKeywordMatchMode)
    );
    localStorage.setItem(
      "dailyApplyLimit",
      String(Math.max(0, parseInt(settings.dailyApplyLimit, 10) || 0))
    );
    localStorage.setItem(
      "randomDelayEnabled",
      Boolean(settings.randomDelayEnabled).toString()
    );
    localStorage.setItem(
      "autoSendIntro",
      Boolean(settings.autoSendIntro).toString()
    );
    localStorage.setItem(
      "onlyFollowUpUserInitiated",
      Boolean(settings.onlyFollowUpUserInitiated).toString()
    );
    localStorage.setItem(
      "autoSendResumeOnRequest",
      Boolean(settings.autoSendResumeOnRequest).toString()
    );
    localStorage.setItem(
      "autoSkipRejected",
      Boolean(settings.autoSkipRejected).toString()
    );
    localStorage.setItem(
      "autoAgreeExchangeContact",
      Boolean(settings.autoAgreeExchangeContact).toString()
    );
    localStorage.setItem(
      "chatSpeedMode",
      settings.chatSpeedMode || "balanced"
    );
    localStorage.setItem(
      "chatPollMaxDepth",
      String(Math.max(5, parseInt(settings.chatPollMaxDepth, 10) || 60))
    );
    if (typeof UI !== "undefined" && typeof UI.updateStatusBar === "function") {
      UI.updateStatusBar();
    }
  }

  // 把时间戳格式化为简短日期字符串
  function _formatDeliveredTime(ts) {
    if (!ts) return "—";
    try {
      const d = new Date(Number(ts));
      if (isNaN(d.getTime())) return "—";
      const pad = (n) => String(n).padStart(2, "0");
      return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
    } catch (e) {
      return "—";
    }
  }

  /**
   * 渲染已投递记录列表到指定容器
   * @param {HTMLElement} listContainer - 列表容器
   * @param {string} keyword - 搜索关键词
   */
  function renderDeliveredRecordsInto(listContainer, keyword = "") {
    if (!listContainer) return;
    const records = DeliveredRecordManager.search(keyword);
    listContainer.innerHTML = "";

    const count = Array.isArray(records) ? records.length : 0;
    const countTip = listContainer.parentElement?.querySelector(".delivered-count-tip");
    if (countTip) {
      countTip.textContent = keyword
        ? `搜索结果：${count} 条`
        : `共 ${count} 条记录`;
    }

    if (count === 0) {
      const empty = document.createElement("div");
      empty.textContent = keyword ? "没有匹配的记录" : "暂无投递记录";
      empty.style.cssText = `
          text-align: center;
          color: #9ca3af;
          padding: 40px 10px;
          font-size: 14px;
      `;
      listContainer.append(empty);
      return;
    }

    for (const r of records) {
      const item = document.createElement("div");
      item.style.cssText = `
          display: flex;
          align-items: flex-start;
          gap: 10px;
          padding: 10px 12px;
          border: 1px solid #e5e7eb;
          border-radius: 8px;
          margin-bottom: 8px;
          background: rgba(0,0,0,0.02);
      `;

      const info = document.createElement("div");
      info.style.cssText = `flex: 1; min-width: 0;`;

      const titleLine = document.createElement("div");
      titleLine.style.cssText = `font-weight: 600; color: #1f2937; font-size: 14px; word-break: break-all;`;
      titleLine.textContent = `${r.title || "未知职位"} · ${r.company || "未知公司"}`;

      const metaLine = document.createElement("div");
      metaLine.style.cssText = `color: #6b7280; font-size: 12px; margin-top: 4px; word-break: break-all;`;
      const salaryText = r.salary ? `💰 ${r.salary}` : "💰 薪资未知";
      const locText = r.location ? ` · 📍 ${r.location}` : "";
      const hrText = r.hrName ? ` · HR: ${r.hrName}` : "";
      metaLine.textContent = `${salaryText}${locText}${hrText}`;

      const timeLine = document.createElement("div");
      timeLine.style.cssText = `color: #9ca3af; font-size: 11px; margin-top: 4px;`;
      timeLine.textContent = `最近投递：${_formatDeliveredTime(r.lastAppliedAt)}（首次：${_formatDeliveredTime(r.firstAppliedAt)}）`;

      info.append(titleLine, metaLine, timeLine);

      const delBtn = document.createElement("button");
      delBtn.textContent = "删除";
      delBtn.style.cssText = `
          padding: 4px 10px;
          border-radius: 6px;
          border: 1px solid rgba(220, 53, 69, 0.5);
          background: rgba(220, 53, 69, 0.08);
          color: rgba(220, 53, 69, 0.9);
          cursor: pointer;
          font-size: 12px;
          flex-shrink: 0;
          transition: all 0.2s ease;
      `;
      delBtn.addEventListener("mouseenter", () => {
        delBtn.style.backgroundColor = "rgba(220, 53, 69, 0.2)";
      });
      delBtn.addEventListener("mouseleave", () => {
        delBtn.style.backgroundColor = "rgba(220, 53, 69, 0.08)";
      });
      delBtn.addEventListener("click", () => {
        if (DeliveredRecordManager.removeRecord(r.key)) {
          showNotification("已删除该记录");
          renderDeliveredRecordsInto(listContainer, keyword);
        }
      });

      item.append(info, delBtn);
      listContainer.append(item);
    }
  }

  /**
   * 刷新所有可见的已投递记录列表（设置 Tab 与头部独立弹窗共用）
   */
  function refreshDeliveredRecordsView() {
    const containers = document.querySelectorAll(".delivered-records-list");
    containers.forEach((c) => {
      const searchInput = c.parentElement?.querySelector(".delivered-search-input");
      renderDeliveredRecordsInto(c, searchInput ? searchInput.value.trim() : "");
    });
  }

  /**
   * 同步主面板、设置弹窗 Tab、独立投递记录弹窗中的全部防重投控件状态
   */
  function syncDedupControlsUI(scope = document) {
    const root = scope && typeof scope.querySelectorAll === "function" ? scope : document;
    const mode = normalizeDedupMode(settings.dedupMode);
    const maxCnt = Math.max(0, parseInt(settings.dedupCompanyMaxCount, 10) || 0);
    const coolDays = Math.max(0, parseInt(settings.dedupCooldownDays, 10) || 0);
    const limitApplicable =
      mode !== DEDUP_MODES.OFF && mode !== DEDUP_MODES.COMPANY;
    const coolApplicable = mode !== DEDUP_MODES.OFF;

    root.querySelectorAll(".bh-dedup-mode-select").forEach((el) => {
      if (el.value !== mode) el.value = mode;
    });
    root.querySelectorAll(".bh-dedup-max-input").forEach((el) => {
      if (document.activeElement !== el) el.value = String(maxCnt);
      el.disabled = !limitApplicable;
      el.style.opacity = limitApplicable ? "1" : "0.45";
    });
    root.querySelectorAll(".bh-dedup-cooldown-input").forEach((el) => {
      if (document.activeElement !== el) el.value = String(coolDays);
      el.disabled = !coolApplicable;
      el.style.opacity = coolApplicable ? "1" : "0.45";
    });

    const descMap = {
      [DEDUP_MODES.HR_JOB]:
        "推荐：只跳过「同公司+同职位+同HR」；同一公司其他 HR 招同职位、或该公司新开职位都会照常投递争取机会。",
      [DEDUP_MODES.COMPANY_HR]:
        "同一家公司同一个 HR 只投 1 次，但该公司其他 HR 发布的岗位照常投递。",
      [DEDUP_MODES.COMPANY_JOB]:
        "同一家公司同一个岗位只投 1 个 HR，该公司新开的其他职位照常投递。",
      [DEDUP_MODES.COMPANY]:
        "严格模式：同一家公司只要在冷却期内投过任意职位，其他岗位和其他 HR 全部跳过。",
      [DEDUP_MODES.OFF]:
        "关闭本地拦截：只要 BOSS 页面按钮显示「立即沟通」就投递，显示「继续沟通」自动跳过。",
    };
    root.querySelectorAll(".bh-dedup-mode-hint").forEach((el) => {
      el.textContent = descMap[mode] || "";
    });
  }

  /**
   * 构建「投递记录」面板内容（防重投策略 + 列表 + 搜索 + 清除 + WebDAV 配置 + 导入导出）
   * 返回面板根 div（调用方可继续设置 id / display）
   */
  function createDeliveredRecordsPanel() {
    const panel = document.createElement("div");
    panel.style.cssText = `display: flex; flex-direction: column; gap: 16px;`;

    // ---- 防重复投递策略区 ----
    const dedupSection = document.createElement("div");
    dedupSection.style.cssText = `
        border: 1px solid #e5e7eb;
        border-radius: 10px;
        padding: 14px;
        background: #fff;
    `;

    const dedupTitle = document.createElement("div");
    dedupTitle.style.cssText = `font-weight: 600; color: #1f2937; font-size: 15px; margin-bottom: 8px;`;
    dedupTitle.textContent = "防重复投递策略";

    const modeSelect = document.createElement("select");
    modeSelect.className = "bh-dedup-mode-select";
    modeSelect.style.cssText = `
        width: 100%;
        padding: 8px 10px;
        border-radius: 8px;
        border: 1px solid #d1d5db;
        font-size: 13px;
        color: #1f2937;
        background: #fff;
        box-sizing: border-box;
    `;
    modeSelect.innerHTML = `
      <option value="${DEDUP_MODES.HR_JOB}">精准防重（推荐 · 仅跳过同公司+同职位+同HR，新职位/其他HR可投）</option>
      <option value="${DEDUP_MODES.COMPANY_HR}">同一HR只投1次（同公司其他HR可继续投）</option>
      <option value="${DEDUP_MODES.COMPANY_JOB}">同公司同岗位只投1次（该公司新开职位可投）</option>
      <option value="${DEDUP_MODES.COMPANY}">严格：同公司任意岗位不重投（旧版行为）</option>
      <option value="${DEDUP_MODES.OFF}">不限制（仅按BOSS「立即沟通」按钮判断）</option>
    `;
    modeSelect.value = normalizeDedupMode(settings.dedupMode);

    const modeHint = document.createElement("div");
    modeHint.className = "bh-dedup-mode-hint";
    modeHint.style.cssText = `color: #6b7280; font-size: 12px; margin-top: 6px; line-height: 1.5;`;

    const guardGrid = document.createElement("div");
    guardGrid.style.cssText = `
        display: grid;
        grid-template-columns: 1fr 1fr;
        gap: 10px;
        margin-top: 10px;
    `;

    const maxWrap = document.createElement("div");
    const maxLbl = document.createElement("label");
    maxLbl.textContent = "同公司最多投几次（0=不限，防刷屏）";
    maxLbl.style.cssText = `display:block;color:#374151;font-size:12px;margin-bottom:4px;`;
    const maxInput = document.createElement("input");
    maxInput.type = "number";
    maxInput.min = "0";
    maxInput.max = "99";
    maxInput.step = "1";
    maxInput.className = "bh-dedup-max-input";
    maxInput.value = String(settings.dedupCompanyMaxCount ?? 5);
    maxInput.style.cssText = `
        width: 100%;
        padding: 7px 10px;
        border-radius: 8px;
        border: 1px solid #d1d5db;
        font-size: 13px;
        box-sizing: border-box;
    `;
    maxWrap.append(maxLbl, maxInput);

    const coolWrap = document.createElement("div");
    const coolLbl = document.createElement("label");
    coolLbl.textContent = "记录冷却天数（过期自动解锁，0=永久）";
    coolLbl.style.cssText = `display:block;color:#374151;font-size:12px;margin-bottom:4px;`;
    const coolInput = document.createElement("input");
    coolInput.type = "number";
    coolInput.min = "0";
    coolInput.max = "365";
    coolInput.step = "1";
    coolInput.className = "bh-dedup-cooldown-input";
    coolInput.value = String(settings.dedupCooldownDays ?? 14);
    coolInput.style.cssText = `
        width: 100%;
        padding: 7px 10px;
        border-radius: 8px;
        border: 1px solid #d1d5db;
        font-size: 13px;
        box-sizing: border-box;
    `;
    coolWrap.append(coolLbl, coolInput);

    const handleDedupChange = () => {
      const mode = normalizeDedupMode(modeSelect.value);
      const maxCnt = Math.max(0, parseInt(maxInput.value, 10) || 0);
      const coolDays = Math.max(0, parseInt(coolInput.value, 10) || 0);
      settings.dedupMode = mode;
      settings.dedupCompanyMaxCount = maxCnt;
      settings.dedupCooldownDays = coolDays;
      settings.skipDelivered = mode !== DEDUP_MODES.OFF;
      saveSettings();
      syncDedupControlsUI();
    };
    modeSelect.addEventListener("change", handleDedupChange);
    maxInput.addEventListener("input", handleDedupChange);
    coolInput.addEventListener("input", handleDedupChange);

    guardGrid.append(maxWrap, coolWrap);
    dedupSection.append(dedupTitle, modeSelect, modeHint, guardGrid);
    panel.append(dedupSection);

    // ---- 记录列表区 ----
    const recordsSection = document.createElement("div");
    recordsSection.style.cssText = `
        border: 1px solid #e5e7eb;
        border-radius: 10px;
        padding: 14px;
        background: #fff;
    `;

    const recordsHeader = document.createElement("div");
    recordsHeader.style.cssText = `
        display: flex;
        justify-content: space-between;
        align-items: center;
        margin-bottom: 10px;
        gap: 10px;
        flex-wrap: wrap;
    `;

    const recordsTitle = document.createElement("div");
    recordsTitle.style.cssText = `font-weight: 600; color: #1f2937; font-size: 15px;`;
    recordsTitle.textContent = "已投递记录";

    const countTip = document.createElement("span");
    countTip.className = "delivered-count-tip";
    countTip.style.cssText = `color: #6b7280; font-size: 12px;`;
    countTip.textContent = `共 ${DeliveredRecordManager.getAll().length} 条记录`;

    const clearAllBtn = document.createElement("button");
    clearAllBtn.textContent = "清空全部";
    clearAllBtn.style.cssText = `
        padding: 5px 12px;
        border-radius: 6px;
        border: 1px solid rgba(220, 53, 69, 0.5);
        background: rgba(220, 53, 69, 0.08);
        color: rgba(220, 53, 69, 0.9);
        cursor: pointer;
        font-size: 12px;
        transition: all 0.2s ease;
    `;
    clearAllBtn.addEventListener("mouseenter", () => {
      clearAllBtn.style.backgroundColor = "rgba(220, 53, 69, 0.2)";
    });
    clearAllBtn.addEventListener("mouseleave", () => {
      clearAllBtn.style.backgroundColor = "rgba(220, 53, 69, 0.08)";
    });
    clearAllBtn.addEventListener("click", () => {
      if (!confirm("确定要清空全部投递记录吗？此操作不可撤销。")) return;
      DeliveredRecordManager.clearAll();
      showNotification("已清空全部投递记录");
      refreshDeliveredRecordsView();
    });

    recordsHeader.append(recordsTitle, countTip, clearAllBtn);

    const searchInput = document.createElement("input");
    searchInput.type = "text";
    searchInput.placeholder = "搜索 公司 / 职位 / HR / 薪资…";
    searchInput.className = "delivered-search-input";
    searchInput.style.cssText = `
        width: 100%;
        padding: 8px 12px;
        border-radius: 8px;
        border: 1px solid #d1d5db;
        font-size: 13px;
        margin-bottom: 10px;
        box-sizing: border-box;
        transition: all 0.2s ease;
    `;
    addFocusBlurEffects(searchInput);

    const listContainer = document.createElement("div");
    listContainer.className = "delivered-records-list";
    listContainer.style.cssText = `
        max-height: 320px;
        overflow-y: auto;
        border: 1px solid #e5e7eb;
        border-radius: 8px;
        padding: 10px;
        background: #fff;
    `;

    let searchTimer = null;
    searchInput.addEventListener("input", () => {
      clearTimeout(searchTimer);
      searchTimer = setTimeout(() => {
        renderDeliveredRecordsInto(listContainer, searchInput.value.trim());
      }, 200);
    });

    recordsSection.append(recordsHeader, searchInput, listContainer);
    panel.append(recordsSection);

    // ---- WebDAV 配置区 ----
    const webdavSection = document.createElement("div");
    webdavSection.style.cssText = `
        border: 1px solid #e5e7eb;
        border-radius: 10px;
        padding: 14px;
        background: #fff;
    `;

    const webdavTitle = document.createElement("div");
    webdavTitle.style.cssText = `font-weight: 600; color: #1f2937; font-size: 15px; margin-bottom: 10px;`;
    webdavTitle.textContent = "WebDAV 同步";

    const webdavHint = document.createElement("div");
    webdavHint.style.cssText = `color: #6b7280; font-size: 12px; margin-bottom: 12px; line-height: 1.6;`;
    webdavHint.innerHTML = `手动导出/导入。仅按 <b>职位+公司+薪资</b> 三要素去重合并，不自动同步。<br>跨域请求依赖脚本头 <code>@connect</code> 白名单（默认 <code>*</code>，可改为你的 WebDAV 域名）。`;

    const fieldStyle = `
        width: 100%;
        padding: 8px 12px;
        border-radius: 8px;
        border: 1px solid #d1d5db;
        font-size: 13px;
        box-sizing: border-box;
        transition: all 0.2s ease;
    `;
    const labelStyle = `display:block; color:#374151; font-size:12px; margin-bottom:4px; margin-top:10px;`;

    const urlLabel = document.createElement("label");
    urlLabel.textContent = "WebDAV 服务器地址（如 https://dav.example.com）";
    urlLabel.style.cssText = labelStyle;
    const urlInput = document.createElement("input");
    urlInput.type = "text";
    urlInput.value = state.webdav.url;
    urlInput.placeholder = "https://dav.example.com";
    urlInput.style.cssText = fieldStyle;
    addFocusBlurEffects(urlInput);

    const pathLabel = document.createElement("label");
    pathLabel.textContent = "文件路径（默认 /boss-helper/delivered.json）";
    pathLabel.style.cssText = labelStyle;
    const pathInput = document.createElement("input");
    pathInput.type = "text";
    pathInput.value = state.webdav.path;
    pathInput.style.cssText = fieldStyle;
    addFocusBlurEffects(pathInput);

    const userLabel = document.createElement("label");
    userLabel.textContent = "账号（可选）";
    userLabel.style.cssText = labelStyle;
    const userInput = document.createElement("input");
    userInput.type = "text";
    userInput.value = state.webdav.username;
    userInput.style.cssText = fieldStyle;
    addFocusBlurEffects(userInput);

    const passLabel = document.createElement("label");
    passLabel.textContent = "密码（可选，本地加密存储）";
    passLabel.style.cssText = labelStyle;
    const passInput = document.createElement("input");
    passInput.type = "password";
    passInput.value = state.webdav.password;
    passInput.style.cssText = fieldStyle;
    addFocusBlurEffects(passInput);

    // 同步按钮区
    const btnRow = document.createElement("div");
    btnRow.style.cssText = `
        display: flex;
        gap: 8px;
        margin-top: 14px;
        flex-wrap: wrap;
    `;

    // 保存当前输入到 state（供 test/export/import 使用）
    const syncInputsToState = () => {
      state.webdav.url = urlInput.value.trim();
      state.webdav.path = pathInput.value.trim() || CONFIG.WEBDAV.DEFAULT_PATH;
      state.webdav.username = userInput.value.trim();
      state.webdav.password = passInput.value;
    };

    const makeActionBtn = (label, color, action) => {
      const btn = document.createElement("button");
      btn.textContent = label;
      btn.style.cssText = `
          padding: 7px 14px;
          border-radius: 8px;
          border: none;
          font-size: 13px;
          font-weight: 500;
          cursor: pointer;
          transition: all 0.2s ease;
          background: ${color};
          color: white;
      `;
      btn.addEventListener("click", async () => {
        if (btn.dataset.loading === "1") return;
        const originalText = btn.textContent;
        btn.dataset.loading = "1";
        btn.textContent = "处理中…";
        btn.style.opacity = "0.7";
        try {
          syncInputsToState();
          // 即时持久化配置（密码加密）
          localStorage.setItem("webdavUrl", state.webdav.url);
          localStorage.setItem("webdavPath", state.webdav.path);
          localStorage.setItem("webdavUsername", state.webdav.username);
          localStorage.setItem(
            "webdavPasswordEnc",
            _encryptWebdavPassword(state.webdav.password)
          );
          await action();
        } catch (e) {
          showNotification(e.message || "操作失败", "error");
        } finally {
          btn.dataset.loading = "0";
          btn.textContent = originalText;
          btn.style.opacity = "1";
        }
      });
      return btn;
    };

    const testBtn = makeActionBtn("测试连接", "#6b7280", async () => {
      const r = await WebDAVManager.testConnection();
      showNotification(r.message, r.ok ? "success" : "error");
    });

    const exportBtn = makeActionBtn("导出到 WebDAV", "rgba(0, 123, 255, 0.9)", async () => {
      const r = await WebDAVManager.exportToWebDAV();
      showNotification(r.message, r.ok ? "success" : "error");
    });

    const importBtn = makeActionBtn("从 WebDAV 导入", "rgba(40, 167, 69, 0.9)", async () => {
      const r = await WebDAVManager.importFromWebDAV();
      showNotification(r.message, r.ok ? "success" : "error");
      if (r.ok) refreshDeliveredRecordsView();
    });

    btnRow.append(testBtn, exportBtn, importBtn);

    webdavSection.append(
      webdavTitle,
      webdavHint,
      urlLabel,
      urlInput,
      pathLabel,
      pathInput,
      userLabel,
      userInput,
      passLabel,
      passInput,
      btnRow
    );
    panel.append(webdavSection);

    // 初次渲染列表并同步防重投说明文案
    renderDeliveredRecordsInto(listContainer, "");
    syncDedupControlsUI(panel);

    return panel;
  }

  function createSettingsDialog() {
    const dialog = document.createElement("div");
    dialog.id = "boss-settings-dialog";
    dialog.style.cssText = `
        position: fixed;
        top: 50%;
        left: 50%;
        transform: translate(-50%, -50%);
        width: clamp(300px, 90vw, 550px);
        height: 80vh;
        background: #ffffff;
        border-radius: 12px;
        box-shadow: 0 10px 30px rgba(0,0,0,0.15);
        z-index: 999999;
        display: none;
        flex-direction: column;
        font-family: 'Segoe UI', sans-serif;
        overflow: hidden;
        transition: all 0.3s ease;
    `;

    dialog.innerHTML += `
        <style>
            #boss-settings-dialog {
                opacity: 0;
                transform: translate(-50%, -50%) scale(0.95);
            }
            #boss-settings-dialog.active {
                opacity: 1;
                transform: translate(-50%, -50%) scale(1);
            }
            .setting-item {
                transition: all 0.2s ease;
            }
            .setting-item:hover {
                background-color: rgba(0, 123, 255, 0.05);
            }
            .multi-select-container {
                position: relative;
                width: 100%;
                margin-top: 10px;
            }
            .multi-select-header {
                display: flex;
                justify-content: space-between;
                align-items: center;
                padding: 10px;
                border-radius: 8px;
                border: 1px solid #d1d5db;
                background: white;
                cursor: pointer;
                transition: all 0.2s ease;
            }
            .multi-select-header:hover {
                border-color: rgba(0, 123, 255, 0.7);
            }
            .multi-select-options {
                position: absolute;
                top: 100%;
                left: 0;
                right: 0;
                max-height: 200px;
                overflow-y: auto;
                border-radius: 8px;
                border: 1px solid #d1d5db;
                background: white;
                z-index: 100;
                box-shadow: 0 4px 10px rgba(0,0,0,0.1);
                display: none;
            }
            .multi-select-option {
                padding: 10px;
                cursor: pointer;
                transition: all 0.2s ease;
            }
            .multi-select-option:hover {
                background-color: rgba(0, 123, 255, 0.05);
            }
            .multi-select-option.selected {
                background-color: rgba(0, 123, 255, 0.1);
            }
            .multi-select-clear {
                color: #666;
                cursor: pointer;
                margin-left: 5px;
            }
            .multi-select-clear:hover {
                color: #333;
            }
        </style>
    `;

    const dialogHeader = createDialogHeader("BOSS海投助手 · 个人设置");

    const dialogContent = document.createElement("div");
    dialogContent.style.cssText = `
        padding: 18px;
        flex: 1;
        overflow-y: auto;
        scrollbar-width: thin;
        scrollbar-color: rgba(0, 123, 255, 0.5) rgba(0, 0, 0, 0.05);
    `;

    dialogContent.innerHTML += `
    <style>
        #boss-settings-dialog ::-webkit-scrollbar {
            width: 8px;
            height: 8px;
        }
        #boss-settings-dialog ::-webkit-scrollbar-track {
            background: rgba(0,0,0,0.05);
            border-radius: 10px;
            margin: 8px 0;
        }
        #boss-settings-dialog ::-webkit-scrollbar-thumb {
            background: rgba(0, 123, 255, 0.5);
            border-radius: 10px;
            box-shadow: 0 1px 3px rgba(0,0,0,0.1);
            transition: all 0.2s ease;
        }
        #boss-settings-dialog ::-webkit-scrollbar-thumb:hover {
            background: rgba(0, 123, 255, 0.7);
            box-shadow: 0 1px 5px rgba(0,0,0,0.15);
        }
    </style>
    `;

    const tabsContainer = document.createElement("div");
    tabsContainer.style.cssText = `
        display: flex;
        border-bottom: 1px solid rgba(0, 123, 255, 0.2);
        margin-bottom: 20px;
    `;

    const aiTab = document.createElement("button");
    aiTab.textContent = "聊天设置";
    aiTab.className = "settings-tab active";
    aiTab.style.cssText = `
        padding: 9px 15px;
        background: rgba(0, 123, 255, 0.9);
        color: white;
        border: none;
        border-radius: 8px 8px 0 0;
        font-weight: 500;
        cursor: pointer;
        transition: all 0.2s ease;
        margin-right: 5px;
    `;

    const advancedTab = document.createElement("button");
    advancedTab.textContent = "高级设置";
    advancedTab.className = "settings-tab";
    advancedTab.style.cssText = `
        padding: 9px 15px;
        background: rgba(0, 0, 0, 0.05);
        color: #333;
        border: none;
        border-radius: 8px 8px 0 0;
        font-weight: 500;
        cursor: pointer;
        transition: all 0.2s ease;
        margin-right: 5px;
    `;

    const deliveredTab = document.createElement("button");
    deliveredTab.textContent = "投递记录";
    deliveredTab.className = "settings-tab";
    deliveredTab.style.cssText = `
        padding: 9px 15px;
        background: rgba(0, 0, 0, 0.05);
        color: #333;
        border: none;
        border-radius: 8px 8px 0 0;
        font-weight: 500;
        cursor: pointer;
        transition: all 0.2s ease;
        margin-right: 5px;
    `;

    tabsContainer.append(aiTab, advancedTab, deliveredTab);

    const aiSettingsPanel = document.createElement("div");
    aiSettingsPanel.id = "ai-settings-panel";

    const roleSettingResult = createSettingItem(
      "AI角色定位",
      "定义AI在对话中的角色和语气特点",
      () => document.getElementById("ai-role-input")
    );

    const roleSetting = roleSettingResult.settingItem;

    const roleInput = document.createElement("textarea");
    roleInput.id = "ai-role-input";
    roleInput.rows = 5;
    roleInput.style.cssText = `
        width: 100%;
        padding: 12px;
        border-radius: 8px;
        border: 1px solid #d1d5db;
        resize: vertical;
        font-size: 14px;
        transition: all 0.2s ease;
        margin-top: 10px;
        opacity: ${state.activation.isActivated ? "1" : "0.5"};
        pointer-events: ${state.activation.isActivated ? "auto" : "none"};
    `;

    addFocusBlurEffects(roleInput);
    roleSetting.append(roleInput);
    aiSettingsPanel.append(roleSetting);

    const greetingsSettingResult = createSettingItem(
      "自我介绍",
      "首次沟通时依次发送的自我介绍内容",
      () => document.getElementById("greetings-container")
    );

    const greetingsSetting = greetingsSettingResult.settingItem;
    const greetingsContainer = document.createElement("div");
    greetingsContainer.id = "greetings-container";
    greetingsContainer.style.cssText = `
        width: 100%;
        margin-top: 10px;
    `;

    const greetingsList = document.createElement("div");
    greetingsList.id = "greetings-list";
    greetingsList.style.cssText = `
        max-height: 200px;
        overflow-y: auto;
        margin-bottom: 10px;
        border: 1px solid #d1d5db;
        border-radius: 8px;
        padding: 10px;
    `;

    const addGreetingBtn = document.createElement("button");
    addGreetingBtn.textContent = "添加自我介绍";
    addGreetingBtn.style.cssText = `
        padding: 6px 12px;
        border-radius: 4px;
        border: 1px solid rgba(0, 123, 255, 0.7);
        background: rgba(0, 123, 255, 0.1);
        color: rgba(0, 123, 255, 0.9);
        cursor: pointer;
        font-size: 13px;
        transition: all 0.2s ease;
        width: 100%;
        margin-top: 8px;
    `;

    addGreetingBtn.addEventListener("mouseenter", () => {
      addGreetingBtn.style.backgroundColor = "rgba(0, 123, 255, 0.2)";
    });

    addGreetingBtn.addEventListener("mouseleave", () => {
      addGreetingBtn.style.backgroundColor = "rgba(0, 123, 255, 0.1)";
    });

    addGreetingBtn.addEventListener("click", () => {
      addGreetingItem();
    });

    greetingsContainer.append(greetingsList, addGreetingBtn);
    greetingsSetting.append(greetingsContainer);
    aiSettingsPanel.append(greetingsSetting);

    const aiGreetingSettingResult = createSettingItem(
      "打招呼语智能微调",
      "开启后第一条打招呼语将根据职位JD自动微调，失败时使用原文",
      () => document.querySelector("#toggle-ai-greeting")
    );

    const aiGreetingSetting = aiGreetingSettingResult.settingItem;
    const aiGreetingDescriptionContainer =
      aiGreetingSettingResult.descriptionContainer;

    const aiGreetingToggle = createToggleSwitch(
      "ai-greeting",
      settings.aiGreetingEnabled,
      (checked) => {
        settings.aiGreetingEnabled = checked;
        state.settings.aiGreetingEnabled = checked;
      },
      true
    );

    aiGreetingDescriptionContainer.append(aiGreetingToggle);
    aiSettingsPanel.append(aiGreetingSetting);

    const advancedSettingsPanel = document.createElement("div");
    advancedSettingsPanel.id = "advanced-settings-panel";
    advancedSettingsPanel.style.display = "none";

    const autoReplySettingResult = createSettingItem(
      "Ai回复模式",
      "开启后Ai将自动回复消息",
      () => document.querySelector("#toggle-auto-reply-mode input")
    );

    const autoReplySetting = autoReplySettingResult.settingItem;
    const autoReplyDescriptionContainer =
      autoReplySettingResult.descriptionContainer;

    const autoReplyToggle = createToggleSwitch(
      "auto-reply-mode",
      settings.autoReply,
      (checked) => {
        settings.autoReply = checked;
      },
      true
    );

    autoReplyDescriptionContainer.append(autoReplyToggle);

    const autoSendResumeSettingResult = createSettingItem(
      "自动发送附件简历",
      "开启后系统将自动发送附件简历给HR",
      () => document.querySelector("#toggle-auto-send-resume input")
    );

    const autoSendResumeSetting = autoSendResumeSettingResult.settingItem;
    const autoSendResumeDescriptionContainer =
      autoSendResumeSettingResult.descriptionContainer;

    const autoSendResumeToggle = createToggleSwitch(
      "auto-send-resume",
      settings.useAutoSendResume,
      (checked) => {
        settings.useAutoSendResume = checked;
      },
      true
    );

    autoSendResumeDescriptionContainer.append(autoSendResumeToggle);

    const excludeHeadhuntersSettingResult = createSettingItem(
      "投递时排除猎头",
      "开启后将不会向猎头职位自动投递简历",
      () => document.querySelector("#toggle-exclude-headhunters input")
    );

    const excludeHeadhuntersSetting =
      excludeHeadhuntersSettingResult.settingItem;
    const excludeHeadhuntersDescriptionContainer =
      excludeHeadhuntersSettingResult.descriptionContainer;

    const excludeHeadhuntersToggle = createToggleSwitch(
      "exclude-headhunters",
      settings.excludeHeadhunters,
      (checked) => {
        settings.excludeHeadhunters = checked;
      },
      true
    );

    excludeHeadhuntersDescriptionContainer.append(excludeHeadhuntersToggle);

    const imageResumeSettingResult = createSettingItem(
      "发送图片简历",
      "首次沟通发送图片简历（需先选择JPG格式图片）",
      () => document.querySelector("#toggle-auto-send-image-resume input")
    );

    const imageResumeSetting = imageResumeSettingResult.settingItem;
    const imageResumeDescriptionContainer =
      imageResumeSettingResult.descriptionContainer;

    if (!state.settings.imageResumes) {
      state.settings.imageResumes = [];
    }

    const fileInputContainer = document.createElement("div");
    fileInputContainer.style.cssText = `
        display: flex;
        flex-direction: column;
        gap: 10px;
        width: 100%;
        margin-top: 10px;
    `;

    const addResumeBtn = document.createElement("button");
    addResumeBtn.id = "add-image-resume-btn";
    addResumeBtn.textContent = "添加图片简历";
    addResumeBtn.style.cssText = `
        padding: 8px 16px;
        border-radius: 6px;
        border: 1px solid rgba(0, 123, 255, 0.7);
        background: rgba(0, 123, 255, 0.1);
        color: rgba(0, 123, 255, 0.9);
        cursor: pointer;
        font-size: 14px;
        transition: all 0.2s ease;
        align-self: flex-start;
        white-space: nowrap;
    `;

    const fileNameDisplay = document.createElement("div");
    fileNameDisplay.id = "image-resume-filename";
    fileNameDisplay.style.cssText = `
        flex: 1;
        padding: 8px;
        border-radius: 6px;
        border: 1px solid #d1d5db;
        background: #f8fafc;
        color: #334155;
        font-size: 14px;
        overflow: hidden;
        white-space: nowrap;
        text-overflow: ellipsis;
    `;
    const resumeCount = state.settings.imageResumes
      ? state.settings.imageResumes.length
      : 0;
    fileNameDisplay.textContent =
      resumeCount > 0 ? `已上传 ${resumeCount} 个简历` : "未选择文件";

    const autoSendImageResumeToggle = (() => {
      const hasImageResumes =
        state.settings.imageResumes && state.settings.imageResumes.length > 0;
      const isValidState = hasImageResumes && settings.useAutoSendImageResume;
      if (!hasImageResumes) settings.useAutoSendImageResume = false;

      return createToggleSwitch(
        "auto-send-image-resume",
        isValidState,
        (checked) => {
          if (
            checked &&
            (!state.settings.imageResumes ||
              state.settings.imageResumes.length === 0)
          ) {
            showNotification("请先选择图片文件", "error");
            settings.useAutoSendImageResume = false;
            return false;
          }
          settings.useAutoSendImageResume = checked;
          return true;
        },
        true
      );
    })();

    const hiddenFileInput = document.createElement("input");
    hiddenFileInput.id = "image-resume-input";
    hiddenFileInput.type = "file";
    hiddenFileInput.accept = ".jpg,.jpeg,.png";
    hiddenFileInput.style.display = "none";

    const uploadedResumesContainer = document.createElement("div");
    uploadedResumesContainer.id = "uploaded-resumes-container";
    uploadedResumesContainer.style.cssText = `
        display: flex;
        flex-direction: column;
        gap: 8px;
        width: 100%;
    `;

    function renderResumeItem(index, resume) {
      const resumeItem = document.createElement("div");
      resumeItem.style.cssText = `
            display: flex;
            align-items: center;
            justify-content: space-between;
            padding: 8px 12px;
            border-radius: 6px;
            background: rgba(0, 0, 0, 0.05);
            font-size: 14px;
        `;

      const fileNameSpan = document.createElement("span");
      fileNameSpan.textContent = resume.path;
      fileNameSpan.style.cssText = `
            flex: 1;
            white-space: nowrap;
            overflow: hidden;
            text-overflow: ellipsis;
            margin-right: 8px;
        `;

      const deleteBtn = document.createElement("button");
      deleteBtn.textContent = "删除";
      deleteBtn.style.cssText = `
            padding: 4px 12px;
            border-radius: 4px;
            border: 1px solid rgba(255, 70, 70, 0.7);
            background: rgba(255, 70, 70, 0.1);
            color: rgba(255, 70, 70, 0.9);
            cursor: pointer;
            font-size: 12px;
        `;

      deleteBtn.addEventListener("click", () => {
        const realIdx = state.settings.imageResumes.indexOf(resume);
        if (realIdx >= 0) {
          state.settings.imageResumes.splice(realIdx, 1);
        }

        resumeItem.remove();

        if (state.settings.imageResumes.length === 0) {
          state.settings.useAutoSendImageResume = false;
          _syncToggleVisual("toggle-auto-send-image-resume", false);
        }

        if (
          typeof StatePersistence !== "undefined" &&
          StatePersistence.saveState
        ) {
          StatePersistence.saveState();
        }
      });

      resumeItem.appendChild(fileNameSpan);
      resumeItem.appendChild(deleteBtn);

      return resumeItem;
    }

    if (state.settings.imageResumes && state.settings.imageResumes.length > 0) {
      state.settings.imageResumes.forEach((resume, index) => {
        const resumeItem = renderResumeItem(index, resume);
        uploadedResumesContainer.appendChild(resumeItem);
      });
    }

    addResumeBtn.addEventListener("click", () => {
      if (state.settings.imageResumes.length >= 5) {
        if (typeof showNotification !== "undefined") {
          showNotification("免费版最多添加5个图片简历", "info");
        } else {
          alert("免费版最多添加5个图片简历");
        }
      } else {
        hiddenFileInput.click();
      }
    });

    hiddenFileInput.addEventListener("change", (e) => {
      if (e.target.files && e.target.files[0]) {
        const file = e.target.files[0];

        const fileName = file.name.toLowerCase();
        if (
          !fileName.endsWith(".jpg") &&
          !fileName.endsWith(".jpeg") &&
          !fileName.endsWith(".png")
        ) {
          if (typeof showNotification !== "undefined") {
            showNotification("仅支持 JPG / PNG 格式的图片文件", "error");
          } else {
            alert("仅支持 JPG / PNG 格式的图片文件");
          }
          hiddenFileInput.value = "";
          return;
        }

        const isDuplicate = state.settings.imageResumes.some(
          (resume) => resume.path === file.name
        );
        if (isDuplicate) {
          if (typeof showNotification !== "undefined") {
            showNotification("该文件名已存在", "error");
          } else {
            alert("该文件名已存在");
          }
          hiddenFileInput.value = "";
          return;
        }

        const reader = new FileReader();
        reader.onload = function (event) {
          const newResume = {
            path: file.name,
            data: event.target.result,
          };

          state.settings.imageResumes.push(newResume);

          const index = state.settings.imageResumes.length - 1;
          const resumeItem = renderResumeItem(index, newResume);
          uploadedResumesContainer.appendChild(resumeItem);

          if (!state.settings.useAutoSendImageResume) {
            state.settings.useAutoSendImageResume = true;
            _syncToggleVisual("toggle-auto-send-image-resume", true);
          }

          hiddenFileInput.value = "";
          if (
            typeof StatePersistence !== "undefined" &&
            StatePersistence.saveState
          ) {
            StatePersistence.saveState();
          }
        };
        reader.readAsDataURL(file);
      }
    });

    fileInputContainer.append(
      addResumeBtn,
      uploadedResumesContainer,
      hiddenFileInput
    );
    imageResumeDescriptionContainer.append(autoSendImageResumeToggle);
    imageResumeSetting.append(fileInputContainer);

    const recruiterStatusSettingResult = createSettingItem(
      "投递招聘者状态（多选）",
      "筛选活跃状态符合要求的招聘者进行投递",
      () => document.querySelector("#recruiter-status-select .select-header")
    );

    const recruiterStatusSetting = recruiterStatusSettingResult.settingItem;

    const statusSelect = document.createElement("div");
    statusSelect.id = "recruiter-status-select";
    statusSelect.className = "custom-select";
    statusSelect.style.cssText = `
        position: relative;
        width: 100%;
        margin-top: 10px;
    `;

    const statusHeader = document.createElement("div");
    statusHeader.className = "select-header";
    statusHeader.style.cssText = `
        display: flex;
        justify-content: space-between;
        align-items: center;
        padding: 12px 16px;
        border-radius: 8px;
        border: 1px solid #e2e8f0;
        background: white;
        cursor: pointer;
        transition: all 0.2s ease;
        box-shadow: 0 1px 2px rgba(0, 0, 0, 0.05);
        min-height: 44px;
    `;

    const statusDisplay = document.createElement("div");
    statusDisplay.className = "select-value";
    statusDisplay.style.cssText = `
        flex: 1;
        text-align: left;
        color: #334155;
        font-size: 14px;
        overflow: hidden;
        white-space: nowrap;
        text-overflow: ellipsis;
    `;
    statusDisplay.textContent = getStatusDisplayText();

    const statusIcon = document.createElement("div");
    statusIcon.className = "select-icon";
    statusIcon.innerHTML = "&#9660;";
    statusIcon.style.cssText = `
        margin-left: 10px;
        color: #64748b;
        transition: transform 0.2s ease;
    `;

    const statusClear = document.createElement("button");
    statusClear.className = "select-clear";
    statusClear.innerHTML = "×";
    statusClear.style.cssText = `
        background: none;
        border: none;
        color: #94a3b8;
        cursor: pointer;
        font-size: 16px;
        margin-left: 8px;
        display: none;
        transition: color 0.2s ease;
    `;

    statusHeader.append(statusDisplay, statusClear, statusIcon);

    const statusOptions = document.createElement("div");
    statusOptions.className = "select-options";
    statusOptions.style.cssText = `
        position: absolute;
        top: calc(100% + 6px);
        left: 0;
        right: 0;
        max-height: 240px;
        overflow-y: auto;
        border-radius: 8px;
        border: 1px solid #e2e8f0;
        background: white;
        z-index: 100;
        box-shadow: 0 10px 15px -3px rgba(0, 0, 0, 0.1), 0 4px 6px -2px rgba(0, 0, 0, 0.05);
        display: none;
        transition: all 0.2s ease;
        scrollbar-width: thin;
        scrollbar-color: #cbd5e1 #f1f5f9;
    `;

    statusOptions.innerHTML += `
        <style>
            .select-options::-webkit-scrollbar {
                width: 6px;
            }
            .select-options::-webkit-scrollbar-track {
                background: #f1f5f9;
                border-radius: 10px;
            }
            .select-options::-webkit-scrollbar-thumb {
                background: #cbd5e1;
                border-radius: 10px;
            }
            .select-options::-webkit-scrollbar-thumb:hover {
                background: #94a3b8;
            }
        </style>
    `;

    const statusOptionsList = [
      { value: "不限", text: "不限" },
      { value: "在线", text: "在线" },
      { value: "刚刚活跃", text: "刚刚活跃" },
      { value: "今日活跃", text: "今日活跃" },
      { value: "3日内活跃", text: "3日内活跃" },
      { value: "本周活跃", text: "本周活跃" },
      { value: "本月活跃", text: "本月活跃" },
      { value: "半年前活跃", text: "半年前活跃" },
    ];

    statusOptionsList.forEach((option) => {
      const statusOption = document.createElement("div");
      statusOption.className =
        "select-option" +
        (settings.recruiterActivityStatus &&
          Array.isArray(settings.recruiterActivityStatus) &&
          settings.recruiterActivityStatus.includes(option.value)
          ? " selected"
          : "");
      statusOption.dataset.value = option.value;
      statusOption.style.cssText = `
            padding: 12px 16px;
            cursor: pointer;
            transition: all 0.2s ease;
            display: flex;
            align-items: center;
            font-size: 14px;
            color: #334155;
        `;

      const checkIcon = document.createElement("span");
      checkIcon.className = "check-icon";
      checkIcon.innerHTML = "✓";
      checkIcon.style.cssText = `
            margin-right: 8px;
            color: rgba(0, 123, 255, 0.9);
            font-weight: bold;
            display: ${settings.recruiterActivityStatus &&
          Array.isArray(settings.recruiterActivityStatus) &&
          settings.recruiterActivityStatus.includes(option.value)
          ? "inline"
          : "none"
        };
        `;

      const textSpan = document.createElement("span");
      textSpan.textContent = option.text;

      statusOption.append(checkIcon, textSpan);

      statusOption.addEventListener("click", (e) => {
        e.stopPropagation();
        toggleStatusOption(option.value);
      });

      statusOptions.appendChild(statusOption);
    });

    statusHeader.addEventListener("click", () => {
      statusOptions.style.display =
        statusOptions.style.display === "block" ? "none" : "block";
      statusIcon.style.transform =
        statusOptions.style.display === "block"
          ? "rotate(180deg)"
          : "rotate(0)";
    });

    statusClear.addEventListener("click", (e) => {
      e.stopPropagation();
      settings.recruiterActivityStatus = ["不限"];
      updateStatusOptions();
    });

    document.addEventListener("click", (e) => {
      if (!statusSelect.contains(e.target)) {
        statusOptions.style.display = "none";
        statusIcon.style.transform = "rotate(0)";
      }
    });

    statusHeader.addEventListener("mouseenter", () => {
      statusHeader.style.borderColor = "rgba(0, 123, 255, 0.5)";
      statusHeader.style.boxShadow = "0 0 0 3px rgba(0, 123, 255, 0.1)";
    });

    statusHeader.addEventListener("mouseleave", () => {
      if (!statusHeader.contains(document.activeElement)) {
        statusHeader.style.borderColor = "#e2e8f0";
        statusHeader.style.boxShadow = "0 1px 2px rgba(0, 0, 0, 0.05)";
      }
    });

    statusHeader.addEventListener("focus", () => {
      statusHeader.style.borderColor = "rgba(0, 123, 255, 0.7)";
      statusHeader.style.boxShadow = "0 0 0 3px rgba(0, 123, 255, 0.2)";
    });

    statusHeader.addEventListener("blur", () => {
      statusHeader.style.borderColor = "#e2e8f0";
      statusHeader.style.boxShadow = "0 1px 2px rgba(0, 0, 0, 0.05)";
    });

    statusSelect.append(statusHeader, statusOptions);
    recruiterStatusSetting.append(statusSelect);

    // ---- 防风控：拟人随机延迟 ----
    const randomDelaySettingResult = createSettingItem(
      "拟人随机延迟",
      "开启后切卡与投递间隔会加入随机抖动，降低触发平台风控概率",
      () => document.querySelector("#toggle-random-delay")
    );
    const randomDelaySetting = randomDelaySettingResult.settingItem;
    const randomDelayToggle = createToggleSwitch(
      "random-delay",
      settings.randomDelayEnabled,
      (checked) => {
        settings.randomDelayEnabled = checked;
      }
    );
    randomDelaySettingResult.descriptionContainer.append(randomDelayToggle);

    // ---- 防风控：每日投递上限 ----
    const dailyLimitSettingResult = createSettingItem(
      "每日投递上限",
      "达到上限后自动暂停海投（填 0 表示不限制，建议 80~120）",
      () => document.getElementById("daily-apply-limit-input")
    );
    const dailyLimitSetting = dailyLimitSettingResult.settingItem;
    const dailyLimitRow = document.createElement("div");
    dailyLimitRow.style.cssText =
      "display:flex;align-items:center;gap:10px;margin-top:10px;";

    const dailyLimitInput = document.createElement("input");
    dailyLimitInput.id = "daily-apply-limit-input";
    dailyLimitInput.type = "number";
    dailyLimitInput.min = "0";
    dailyLimitInput.step = "10";
    dailyLimitInput.value = String(settings.dailyApplyLimit ?? 100);
    dailyLimitInput.style.cssText = `
      width: 110px;
      padding: 8px 10px;
      border-radius: 8px;
      border: 1px solid #d1d5db;
      font-size: 14px;
    `;
    addFocusBlurEffects(dailyLimitInput);

    const resetDailyBtn = document.createElement("button");
    resetDailyBtn.type = "button";
    resetDailyBtn.textContent = "重置今日计数";
    resetDailyBtn.style.cssText = `
      padding: 7px 12px;
      border-radius: 8px;
      border: 1px solid #cbd5e1;
      background: #f8fafc;
      color: #475569;
      cursor: pointer;
      font-size: 12.5px;
    `;
    resetDailyBtn.addEventListener("click", () => {
      state.stats.dailyApplyCount = 0;
      state.stats.dailyApplyDate = getLocalDateStr();
      localStorage.setItem(CONFIG.STORAGE_KEYS.DAILY_APPLY_COUNT, "0");
      localStorage.setItem(
        CONFIG.STORAGE_KEYS.DAILY_APPLY_DATE,
        state.stats.dailyApplyDate
      );
      UI.updateStatusBar();
      showNotification("今日投递计数已清零");
    });

    dailyLimitRow.append(
      dailyLimitInput,
      document.createTextNode("次/天"),
      resetDailyBtn
    );
    dailyLimitSetting.append(dailyLimitRow);

    advancedSettingsPanel.append(
      dailyLimitSetting,
      randomDelaySetting,
      excludeHeadhuntersSetting,
      recruiterStatusSetting,
      autoSendResumeSetting,
      imageResumeSetting,
      autoReplySetting
    );

    // ============ 投递记录 Tab ============
    const deliveredSettingsPanel = createDeliveredRecordsPanel();
    deliveredSettingsPanel.id = "delivered-settings-panel";
    deliveredSettingsPanel.style.display = "none";
    // ============ 投递记录 Tab 结束 ============

    aiTab.addEventListener("click", () => {
      setActiveTab(aiTab, aiSettingsPanel);
    });

    advancedTab.addEventListener("click", () => {
      setActiveTab(advancedTab, advancedSettingsPanel);
    });

    deliveredTab.addEventListener("click", () => {
      setActiveTab(deliveredTab, deliveredSettingsPanel);
      // 切换到该 Tab 时刷新列表
      if (typeof refreshDeliveredRecordsView === "function") {
        refreshDeliveredRecordsView();
      }
    });

    const dialogFooter = document.createElement("div");
    dialogFooter.style.cssText = `
        padding: 15px 20px;
        border-top: 1px solid #e5e7eb;
        display: flex;
        justify-content: flex-end;
        gap: 10px;
        background: rgba(0, 0, 0, 0.03);
    `;

    const cancelBtn = createTextButton("取消", "#e2e8f0", () => {
      dialog.style.display = "none";
    });
    cancelBtn.style.color = "#334155";

    const saveBtn = createTextButton(
      "保存设置",
      "linear-gradient(135deg, #3b82f6, #2563eb)",
      () => {
        try {
          const aiRoleInput = document.getElementById("ai-role-input");
          settings.ai.role = aiRoleInput ? aiRoleInput.value : "";

          const dailyLimitInputEl = document.getElementById(
            "daily-apply-limit-input"
          );
          if (dailyLimitInputEl) {
            settings.dailyApplyLimit = Math.max(
              0,
              parseInt(dailyLimitInputEl.value, 10) || 0
            );
          }

          saveSettings();

          showNotification("设置已保存");
          dialog.style.display = "none";
        } catch (error) {
          showNotification("保存失败: " + error.message, "error");
          console.error("保存设置失败:", error);
        }
      }
    );

    dialogFooter.append(cancelBtn, saveBtn);

    dialogContent.append(
      tabsContainer,
      aiSettingsPanel,
      advancedSettingsPanel,
      deliveredSettingsPanel
    );
    dialog.append(dialogHeader, dialogContent, dialogFooter);

    dialog.addEventListener("click", (e) => {
      if (e.target === dialog) {
        dialog.style.display = "none";
      }
    });

    return dialog;
  }

  function showSettingsDialog() {
    let dialog = document.getElementById("boss-settings-dialog");
    if (!dialog) {
      dialog = createSettingsDialog();
      document.body.appendChild(dialog);
    }

    dialog.style.display = "flex";

    setTimeout(() => {
      dialog.classList.add("active");
      setTimeout(loadSettingsIntoUI, 100);
    }, 10);
  }

  /**
   * 独立的「已投递记录」弹窗（头部 📋 图标入口）
   * 复用 createDeliveredRecordsPanel 的列表+搜索+清除+WebDAV 配置
   */
  function showDeliveredRecordsDialog() {
    let dialog = document.getElementById("boss-delivered-dialog");
    if (!dialog) {
      dialog = document.createElement("div");
      dialog.id = "boss-delivered-dialog";
      dialog.style.cssText = `
          position: fixed;
          top: 50%;
          left: 50%;
          transform: translate(-50%, -50%);
          width: clamp(300px, 90vw, 580px);
          height: 80vh;
          background: #ffffff;
          border-radius: 12px;
          box-shadow: 0 10px 30px rgba(0,0,0,0.15);
          z-index: 999999;
          display: none;
          flex-direction: column;
          font-family: 'Segoe UI', sans-serif;
          overflow: hidden;
      `;

      const header = createDialogHeader("已投递记录", "boss-delivered-dialog");

      const content = document.createElement("div");
      content.style.cssText = `
          flex: 1;
          overflow-y: auto;
          padding: 16px 20px;
          background: #f9fafb;
      `;

      const panel = createDeliveredRecordsPanel();
      panel.style.display = "flex";
      content.append(panel);
      dialog.append(header, content);

      dialog.addEventListener("click", (e) => {
        if (e.target === dialog) dialog.style.display = "none";
      });

      document.body.appendChild(dialog);
    }

    dialog.style.display = "flex";
    setTimeout(() => refreshDeliveredRecordsView(), 10);
  }

  /**
   * 聊天会话状态标记管理弹窗：透明查看「已发模板(仅1次) / 已发简历 / 已拒绝静默 / HR主动搭讪」并支持单条重置或一键清空
   */
  function renderChatSessionsList(listContainer, countEl, keyword = "") {
    if (!listContainer) return;
    const sessions = ChatSessionManager.search(keyword);
    const summary = ChatSessionManager.getSummaryCounts();
    if (countEl) {
      countEl.textContent = `共 ${summary.total} 条（已发模板 ${summary.introSent} · 已发简历 ${summary.resumeSent} · 已拒绝 ${summary.rejected} · HR主动 ${summary.hrInitiated}）`;
    }

    listContainer.innerHTML = "";
    if (!sessions.length) {
      const empty = document.createElement("div");
      empty.style.cssText =
        "text-align:center;color:#94a3b8;padding:36px 10px;font-size:13px;";
      empty.textContent = keyword ? "没有匹配的会话记录" : "暂无聊天跟进标记记录";
      listContainer.appendChild(empty);
      return;
    }

    const makeBadge = (text, bg, color) => {
      const span = document.createElement("span");
      span.textContent = text;
      span.style.cssText = `
        display:inline-block;padding:1px 7px;border-radius:999px;font-size:11px;font-weight:600;
        background:${bg};color:${color};margin-right:4px;margin-top:3px;
      `;
      return span;
    };

    for (const s of sessions) {
      const row = document.createElement("div");
      row.style.cssText = `
        display:flex;align-items:flex-start;justify-content:space-between;gap:10px;
        padding:9px 11px;border:1px solid #e2e8f0;border-radius:8px;margin-bottom:7px;background:#ffffff;
      `;

      const left = document.createElement("div");
      left.style.cssText = "flex:1;min-width:0;";

      const title = document.createElement("div");
      title.style.cssText =
        "font-size:13px;font-weight:600;color:#0f172a;word-break:break-word;";
      title.textContent =
        `${s.hrName || "未知HR"}` +
        (s.company ? ` · ${s.company}` : "") +
        (s.jobTitle ? `（${s.jobTitle}）` : "");

      const badges = document.createElement("div");
      badges.style.cssText = "display:flex;flex-wrap:wrap;align-items:center;";
      if (s.rejected) {
        badges.appendChild(
          makeBadge(`已拒绝静默: ${s.rejectReason || "不合适"}`, "#fee2e2", "#dc2626")
        );
      }
      if (s.introSent) {
        badges.appendChild(makeBadge("模板已发(1次)", "#dcfce7", "#15803d"));
      }
      if (s.resumeSent) {
        badges.appendChild(makeBadge("已发附件简历", "#dbeafe", "#1d4ed8"));
      }
      if (s.imageResumeSent) {
        badges.appendChild(makeBadge("已发图片简历", "#e0e7ff", "#4338ca"));
      }
      if (s.initiator === "hr" && !s.introSent) {
        badges.appendChild(makeBadge("HR主动搭讪(已跳过)", "#fef3c7", "#b45309"));
      }
      if (!s.rejected && !s.introSent && !s.resumeSent && s.initiator !== "hr") {
        badges.appendChild(makeBadge("待跟进", "#f1f5f9", "#475569"));
      }

      const meta = document.createElement("div");
      meta.style.cssText = "font-size:11px;color:#94a3b8;margin-top:4px;";
      meta.textContent = `最近更新：${_formatDeliveredTime(s.updatedAt)}`;

      left.append(title, badges, meta);

      const resetBtn = document.createElement("button");
      resetBtn.type = "button";
      resetBtn.textContent = "重置标记";
      resetBtn.style.cssText = `
        padding:4px 9px;border-radius:6px;border:1px solid #cbd5e1;background:#f8fafc;
        color:#475569;font-size:11.5px;cursor:pointer;white-space:nowrap;flex-shrink:0;
      `;
      resetBtn.addEventListener("click", () => {
        ChatSessionManager.resetSession(s.key);
        renderChatSessionsList(listContainer, countEl, keyword);
        UI.updateStatusBar();
        showNotification(`已重置 ${s.hrName || "该会话"} 的跟进标记`, "info");
      });

      row.append(left, resetBtn);
      listContainer.appendChild(row);
    }
  }

  function showChatSessionsDialog() {
    let dialog = document.getElementById("boss-chat-sessions-dialog");
    if (!dialog) {
      dialog = document.createElement("div");
      dialog.id = "boss-chat-sessions-dialog";
      dialog.style.cssText = `
        position:fixed;top:50%;left:50%;transform:translate(-50%,-50%);
        width:clamp(320px,92vw,600px);height:78vh;background:#ffffff;border-radius:12px;
        box-shadow:0 12px 32px rgba(15,23,42,0.18);z-index:999999;display:none;
        flex-direction:column;font-family:-apple-system,'Segoe UI',sans-serif;overflow:hidden;
      `;

      const header = createDialogHeader(
        "聊天会话标记管理",
        "boss-chat-sessions-dialog"
      );

      const toolbar = document.createElement("div");
      toolbar.style.cssText =
        "padding:12px 16px;border-bottom:1px solid #e2e8f0;background:#f8fafc;display:flex;flex-direction:column;gap:8px;";

      const searchRow = document.createElement("div");
      searchRow.style.cssText = "display:flex;gap:8px;align-items:center;";

      const searchInput = document.createElement("input");
      searchInput.id = "chat-sessions-search";
      searchInput.type = "text";
      searchInput.placeholder = "搜索 HR / 公司 / 岗位 / 拒绝原因...";
      searchInput.style.cssText =
        "flex:1;padding:7px 10px;border:1px solid #cbd5e1;border-radius:8px;font-size:13px;";

      const clearAllBtn = document.createElement("button");
      clearAllBtn.type = "button";
      clearAllBtn.textContent = "清空全部标记";
      clearAllBtn.style.cssText =
        "padding:7px 12px;border-radius:8px;border:1px solid #fca5a5;background:#fef2f2;color:#dc2626;font-size:12px;cursor:pointer;white-space:nowrap;";

      searchRow.append(searchInput, clearAllBtn);

      const countEl = document.createElement("div");
      countEl.id = "chat-sessions-count";
      countEl.style.cssText = "font-size:12px;color:#475569;";

      toolbar.append(searchRow, countEl);

      const listContainer = document.createElement("div");
      listContainer.id = "chat-sessions-list";
      listContainer.style.cssText =
        "flex:1;overflow-y:auto;padding:12px 16px;background:#f9fafb;";

      searchInput.addEventListener("input", () => {
        renderChatSessionsList(listContainer, countEl, searchInput.value);
      });

      clearAllBtn.addEventListener("click", () => {
        if (!window.confirm("确定清空全部聊天防重发/已拒绝标记吗？清空后历史会话可能会重新检查。")) {
          return;
        }
        ChatSessionManager.clearAll();
        renderChatSessionsList(listContainer, countEl, "");
        searchInput.value = "";
        UI.updateStatusBar();
        showNotification("已清空全部聊天标记", "warning");
      });

      dialog.append(header, toolbar, listContainer);
      dialog.addEventListener("click", (e) => {
        if (e.target === dialog) dialog.style.display = "none";
      });
      document.body.appendChild(dialog);
    }

    dialog.style.display = "flex";
    const listEl = document.getElementById("chat-sessions-list");
    const countEl = document.getElementById("chat-sessions-count");
    const searchEl = document.getElementById("chat-sessions-search");
    renderChatSessionsList(listEl, countEl, searchEl ? searchEl.value : "");
  }

  function toggleStatusOption(value) {
    if (value === "不限") {
      settings.recruiterActivityStatus =
        settings.recruiterActivityStatus.includes("不限") ? [] : ["不限"];
    } else {
      if (settings.recruiterActivityStatus.includes("不限")) {
        settings.recruiterActivityStatus = [value];
      } else {
        if (settings.recruiterActivityStatus.includes(value)) {
          settings.recruiterActivityStatus =
            settings.recruiterActivityStatus.filter((v) => v !== value);
        } else {
          settings.recruiterActivityStatus.push(value);
        }

        if (settings.recruiterActivityStatus.length === 0) {
          settings.recruiterActivityStatus = ["不限"];
        }
      }
    }

    if (state.settings) {
      state.settings.recruiterActivityStatus = settings.recruiterActivityStatus;
    }

    updateStatusOptions();
  }

  function updateStatusOptions() {
    const options = document.querySelectorAll(
      "#recruiter-status-select .select-option"
    );
    options.forEach((option) => {
      const isSelected = settings.recruiterActivityStatus.includes(
        option.dataset.value
      );
      option.className = "select-option" + (isSelected ? " selected" : "");
      option.querySelector(".check-icon").style.display = isSelected
        ? "inline"
        : "none";

      if (option.dataset.value === "不限") {
        if (isSelected) {
          options.forEach((opt) => {
            if (opt.dataset.value !== "不限") {
              opt.className = "select-option";
              opt.querySelector(".check-icon").style.display = "none";
            }
          });
        }
      } else if (settings.recruiterActivityStatus.includes("不限")) {
        option.querySelector(".check-icon").style.display = "none";
        option.className = "select-option";
      }
    });

    const valueEl = document.querySelector(
      "#recruiter-status-select .select-value"
    );
    if (valueEl) {
      valueEl.textContent = getStatusDisplayText();
    }

    const clearEl = document.querySelector(
      "#recruiter-status-select .select-clear"
    );
    if (clearEl) {
      clearEl.style.display =
        settings.recruiterActivityStatus.length > 0 &&
          !settings.recruiterActivityStatus.includes("不限")
          ? "inline"
          : "none";
    }

    if (state.settings) {
      state.settings.recruiterActivityStatus = settings.recruiterActivityStatus;
    }
  }

  function getStatusDisplayText() {
    if (settings.recruiterActivityStatus.includes("不限")) {
      return "不限";
    }

    if (settings.recruiterActivityStatus.length === 0) {
      return "请选择";
    }

    if (settings.recruiterActivityStatus.length <= 2) {
      return settings.recruiterActivityStatus.join("、");
    }

    return `${settings.recruiterActivityStatus[0]}、${settings.recruiterActivityStatus[1]}等${settings.recruiterActivityStatus.length}项`;
  }

  function _syncToggleVisual(checkboxId, checked) {
    const input = document.getElementById(checkboxId);
    if (!input) return;
    input.checked = Boolean(checked);
    const wrap = input.closest(".toggle-switch");
    if (wrap) {
      wrap.style.backgroundColor = checked ? "#2563eb" : "#e5e7eb";
      const slider = wrap.querySelector(".toggle-slider");
      if (slider) slider.style.left = checked ? "27px" : "3px";
    }
  }

  function loadSettingsIntoUI() {
    const aiRoleInput = document.getElementById("ai-role-input");
    if (aiRoleInput) {
      aiRoleInput.value = settings.ai.role;
    }

    const dailyLimitInput = document.getElementById("daily-apply-limit-input");
    if (dailyLimitInput) {
      dailyLimitInput.value = String(settings.dailyApplyLimit ?? 100);
    }

    _syncToggleVisual("toggle-auto-reply-mode", settings.autoReply);
    _syncToggleVisual("toggle-ai-greeting", settings.aiGreetingEnabled);
    syncDedupControlsUI();
    _syncToggleVisual("toggle-auto-send-resume", settings.useAutoSendResume);
    _syncToggleVisual("toggle-exclude-headhunters", settings.excludeHeadhunters);
    _syncToggleVisual("toggle-random-delay", settings.randomDelayEnabled);
    _syncToggleVisual(
      "toggle-auto-send-image-resume",
      settings.useAutoSendImageResume &&
        settings.imageResumes &&
        settings.imageResumes.length > 0
    );

    // 渲染已保存的自我介绍列表（修复之前打开设置弹窗空白不回显的缺陷）
    loadGreetings();

    if (typeof UI !== "undefined" && typeof UI.syncStateToMainUI === "function") {
      UI.syncStateToMainUI();
    }

    updateStatusOptions();
  }

  function createDialogHeader(title, dialogId = "boss-settings-dialog") {
    const header = document.createElement("div");
    header.style.cssText = `
        padding: 15px 20px;
        background: linear-gradient(135deg, #2563eb, #1d4ed8);
        color: white;
        font-size: 16.5px;
        font-weight: 600;
        display: flex;
        justify-content: space-between;
        align-items: center;
        position: relative;
        border-radius: 12px 12px 0 0;
    `;

    const titleElement = document.createElement("div");
    titleElement.textContent = title;
    titleElement.style.fontWeight = "600";

    const closeBtn = document.createElement("button");
    closeBtn.innerHTML = "✕";
    closeBtn.title = "关闭";
    closeBtn.style.cssText = `
        width: 28px;
        height: 28px;
        background: rgba(255, 255, 255, 0.2);
        color: white;
        border-radius: 50%;
        display: flex;
        justify-content: center;
        align-items: center;
        cursor: pointer;
        transition: all 0.2s ease;
        border: none;
        font-size: 15px;
        font-weight: bold;
    `;

    closeBtn.addEventListener("mouseenter", () => {
      closeBtn.style.backgroundColor = "rgba(255, 255, 255, 0.3)";
      closeBtn.style.transform = "scale(1.08)";
    });

    closeBtn.addEventListener("mouseleave", () => {
      closeBtn.style.backgroundColor = "rgba(255, 255, 255, 0.2)";
      closeBtn.style.transform = "scale(1)";
    });

    closeBtn.addEventListener("click", () => {
      const dialog = document.getElementById(dialogId);
      if (dialog) {
        dialog.style.display = "none";
      }
    });

    header.append(titleElement, closeBtn);
    return header;
  }

  function createSettingItem(title, description, controlGetter) {
    const settingItem = document.createElement("div");
    settingItem.className = "setting-item";
    settingItem.style.cssText = `
        padding: 15px;
        border-radius: 10px;
        margin-bottom: 15px;
        background: white;
        box-shadow: 0 1px 3px rgba(0,0,0,0.05);
        border: 1px solid rgba(0, 123, 255, 0.1);
        display: flex;
        flex-direction: column;
    `;

    const titleElement = document.createElement("h4");
    titleElement.textContent = title;
    titleElement.style.cssText = `
        margin: 0 0 5px;
        color: #333;
        font-size: 16px;
        font-weight: 500;
    `;

    const descElement = document.createElement("p");
    descElement.textContent = description;
    descElement.style.cssText = `
        margin: 0;
        color: #666;
        font-size: 13px;
        line-height: 1.4;
    `;

    const descriptionContainer = document.createElement("div");
    descriptionContainer.style.cssText = `
        display: flex;
        justify-content: space-between;
        align-items: center;
        width: 100%;
    `;

    const textContainer = document.createElement("div");
    textContainer.append(titleElement, descElement);

    descriptionContainer.append(textContainer);

    settingItem.append(descriptionContainer);

    settingItem.addEventListener("click", () => {
      const control = controlGetter();
      if (control && typeof control.focus === "function") {
        control.focus();
      }
    });

    return {
      settingItem,
      descriptionContainer,
    };
  }

  function createToggleSwitch(
    id,
    isChecked,
    onChange,
    requiresActivation = false
  ) {
    const container = document.createElement("div");
    container.className = "toggle-container";
    container.style.cssText =
      "display: flex; justify-content: space-between; align-items: center;";

    const switchContainer = document.createElement("div");
    switchContainer.className = "toggle-switch";

    const isDisabled = requiresActivation && !state.activation.isActivated;

    switchContainer.style.cssText = `
        position: relative;
        width: 50px;
        height: 26px;
        border-radius: 13px;
        background-color: ${isChecked && !isDisabled ? "rgba(0, 123, 255, 0.9)" : "#e5e7eb"
      };
        cursor: ${isDisabled ? "not-allowed" : "pointer"};
        opacity: ${isDisabled ? "0.5" : "1"};
    `;

    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.id = `toggle-${id}`;
    checkbox.checked = isChecked;
    checkbox.style.display = "none";

    const slider = document.createElement("span");
    slider.className = "toggle-slider";
    slider.style.cssText = `
        position: absolute;
        top: 3px;
        left: ${isChecked ? "27px" : "3px"};
        width: 20px;
        height: 20px;
        border-radius: 50%;
        background-color: white;
        box-shadow: 0 1px 3px rgba(0,0,0,0.2);
        transition: none;
    `;

    const forceUpdateUI = (checked) => {
      if (isDisabled) return;

      checkbox.checked = checked;
      switchContainer.style.backgroundColor = checked
        ? "rgba(0, 123, 255, 0.9)"
        : "#e5e7eb";
      slider.style.left = checked ? "27px" : "3px";
    };

    checkbox.addEventListener("change", () => {
      if (isDisabled) {
        forceUpdateUI(!checkbox.checked);
        return;
      }

      let allowChange = true;

      if (onChange) {
        allowChange = onChange(checkbox.checked) !== false;
      }

      if (!allowChange) {
        forceUpdateUI(!checkbox.checked);
        return;
      }

      forceUpdateUI(checkbox.checked);
    });

    switchContainer.addEventListener("click", () => {
      if (isDisabled) {
        return;
      }

      const newState = !checkbox.checked;

      if (onChange) {
        if (onChange(newState) !== false) {
          forceUpdateUI(newState);
        }
      } else {
        forceUpdateUI(newState);
      }
    });

    switchContainer.append(checkbox, slider);
    container.append(switchContainer);

    return container;
  }

  function createTextButton(text, backgroundColor, onClick) {
    const button = document.createElement("button");
    button.textContent = text;
    button.style.cssText = `
        padding: 9px 18px;
        border-radius: 8px;
        border: none;
        font-size: 14px;
        font-weight: 500;
        cursor: pointer;
        transition: all 0.2s ease;
        background: ${backgroundColor};
        color: white;
    `;

    button.addEventListener("click", onClick);

    return button;
  }

  function addFocusBlurEffects(element) {
    element.addEventListener("focus", () => {
      element.style.borderColor = "rgba(0, 123, 255, 0.7)";
      element.style.boxShadow = "0 0 0 3px rgba(0, 123, 255, 0.2)";
    });

    element.addEventListener("blur", () => {
      element.style.borderColor = "#d1d5db";
      element.style.boxShadow = "none";
    });
  }

  function setActiveTab(tab, panel) {
    const tabs = document.querySelectorAll(".settings-tab");
    const panels = [
      document.getElementById("ai-settings-panel"),
      document.getElementById("advanced-settings-panel"),
      document.getElementById("delivered-settings-panel"),
    ];

    tabs.forEach((t) => {
      t.classList.remove("active");
      t.style.backgroundColor = "rgba(0, 0, 0, 0.05)";
      t.style.color = "#333";
    });

    panels.forEach((p) => {
      p.style.display = "none";
    });

    tab.classList.add("active");
    tab.style.backgroundColor = "rgba(0, 123, 255, 0.9)";
    tab.style.color = "white";

    panel.style.display = "block";
  }

  function showNotification(message, type = "success") {
    const colorMap = {
      success: "rgba(16, 185, 129, 0.95)",
      warning: "rgba(245, 158, 11, 0.95)",
      error: "rgba(239, 68, 68, 0.95)",
      info: "rgba(37, 99, 235, 0.95)",
    };
    const bgColor = colorMap[type] || colorMap.success;

    const notification = document.createElement("div");
    notification.style.cssText = `
        position: fixed;
        top: 22px;
        left: 50%;
        transform: translateX(-50%) translateY(-6px);
        background: ${bgColor};
        color: #ffffff;
        padding: 10px 18px;
        border-radius: 10px;
        font-size: 13px;
        font-weight: 500;
        box-shadow: 0 8px 24px rgba(15, 23, 42, 0.22);
        z-index: 2147483647;
        opacity: 0;
        transition: opacity 0.25s ease, transform 0.25s ease;
        max-width: 85vw;
        text-align: center;
    `;

    notification.textContent = message;
    document.body.appendChild(notification);

    requestAnimationFrame(() => {
      notification.style.opacity = "1";
      notification.style.transform = "translateX(-50%) translateY(0)";
    });
    setTimeout(() => {
      notification.style.opacity = "0";
      notification.style.transform = "translateX(-50%) translateY(-6px)";
      setTimeout(() => {
        if (notification.parentNode) notification.parentNode.removeChild(notification);
      }, 280);
    }, type === "error" || type === "warning" ? 3200 : 2200);
  }

  const Core = {
    CONFIG,

    messageObserver: null,
    lastProcessedMessage: null,
    processingMessage: false,
    currentMonitoredHR: null,

    domCache: {},

    getCachedElement(selector, forceRefresh = false) {
      if (forceRefresh || !this.domCache[selector]) {
        this.domCache[selector] = document.querySelector(selector);
      }
      return this.domCache[selector];
    },

    getCachedElements(selector, forceRefresh = false) {
      if (forceRefresh || !this.domCache[selector + "[]"]) {
        this.domCache[selector + "[]"] = document.querySelectorAll(selector);
      }
      return this.domCache[selector + "[]"];
    },

    runToken: 0,
    isLoopActive: false,

    clearDomCache() {
      this.domCache = {};
    },

    humanDelay(baseMs) {
      const base = Math.max(0, Number(baseMs) || 0);
      if (!settings.randomDelayEnabled || base <= 0) {
        return this.delay(base);
      }
      // 拟人随机抖动：0.75x ~ 1.35x
      const factor = 0.75 + Math.random() * 0.6;
      return this.delay(Math.round(base * factor));
    },

    /**
     * 检测平台每日沟通上限或安全/滑块验证弹窗
     */
    detectRiskOrLimitModal() {
      try {
        const captchaSelectors = [
          "#nc_1_n1z",
          ".geetest_widget",
          ".verify-slider",
          ".wrap-verify-slider",
          ".security-check-dialog",
        ];
        for (const sel of captchaSelectors) {
          const el = document.querySelector(sel);
          if (el && el.offsetParent !== null) {
            return {
              hit: true,
              type: "risk",
              message: "检测到人机/滑块安全验证，已自动暂停保护账号",
            };
          }
        }

        const dialogSelectors = [
          ".dialog-wrap",
          ".boss-popup__wrapper",
          ".boss-layer__wrapper",
          ".chat-block-dialog",
          ".greet-boss-dialog",
          "[class*='dialog-container']",
        ];
        const candidates = document.querySelectorAll(dialogSelectors.join(","));
        for (const el of candidates) {
          if (
            !el ||
            el.closest("#boss-pro-panel, #boss-settings-dialog, #boss-delivered-dialog")
          ) {
            continue;
          }
          const style = window.getComputedStyle(el);
          if (
            style.display === "none" ||
            style.visibility === "hidden" ||
            Number(style.opacity) === 0
          ) {
            continue;
          }
          const text = (el.textContent || "").replace(/\s+/g, " ").trim();
          if (!text) continue;

          if (
            /今日沟通.*上限|沟通人数.*上限|沟通次数.*上限|已达今日上限|明日再来|明天再来/.test(
              text
            )
          ) {
            return {
              hit: true,
              type: "limit",
              message: "检测到 BOSS 今日沟通已达上限，已自动暂停海投",
            };
          }
          if (
            /安全验证|滑动验证|拖动滑块|人机验证|操作过于频繁|账号存在异常/.test(
              text
            )
          ) {
            return {
              hit: true,
              type: "risk",
              message: "检测到平台安全验证或频率限制，已自动暂停海投",
            };
          }
        }
        return { hit: false, type: "", message: "" };
      } catch (_) {
        return { hit: false, type: "", message: "" };
      }
    },

    _stopWithAlert(message, type = "warning") {
      this.log(message, type === "error" ? "error" : "warn");
      UI.notify(message, type);
      if (state.isRunning) {
        if (
          UI.currentPageType === UI.PAGE_TYPES.CHAT ||
          location.pathname.includes("/chat")
        ) {
          toggleChatProcess();
        } else {
          toggleProcess();
        }
      }
    },

    async cancellableDelay(ms, token, options = {}) {
      const total = Math.max(0, Number(ms) || 0);
      if (total <= 0) return state.isRunning && this.runToken === token;
      const step = 150;
      const end = Date.now() + total;
      while (Date.now() < end) {
        if (!state.isRunning || this.runToken !== token) return false;
        if (options.wakeOnUnread && this.hasAnyUnreadChatItem()) {
          return true;
        }
        await this.delay(Math.min(step, Math.max(10, end - Date.now())));
      }
      return state.isRunning && this.runToken === token;
    },

    async startProcessing() {
      const token = ++this.runToken;
      this.isLoopActive = true;

      try {
        if (location.pathname.includes("/jobs")) {
          await this.autoScrollJobList(token);
        } else if (location.pathname.includes("/chat")) {
          this.resetChatEngineState();
        }

        while (state.isRunning && this.runToken === token) {
          if (location.pathname.includes("/jobs")) {
            await this.processJobList(token);
            if (!state.isRunning || this.runToken !== token) break;
            await this.cancellableDelay(
              settings.randomDelayEnabled
                ? Math.round(CONFIG.BASIC_INTERVAL * (0.75 + Math.random() * 0.6))
                : CONFIG.BASIC_INTERVAL,
              token
            );
          } else if (location.pathname.includes("/chat")) {
            await this.handleChatPage(token);
          } else {
            break;
          }
        }
      } finally {
        if (this.runToken === token) {
          this.isLoopActive = false;
        }
      }
    },

    async autoScrollJobList(token) {
      return new Promise((resolve) => {
        const cardSelector = "li.job-card-box";
        const maxHistory = 3;
        const waitTime = CONFIG.BASIC_INTERVAL;
        let cardCountHistory = [];
        let isStopped = false;
        let settled = false;

        const finish = (val) => {
          if (settled) return;
          settled = true;
          resolve(val);
        };

        const scrollStep = async () => {
          if (isStopped || !state.isRunning || this.runToken !== token) {
            finish(null);
            return;
          }

          window.scrollTo({
            top: document.documentElement.scrollHeight,
            behavior: "smooth",
          });
          await this.humanDelay(waitTime);

          if (isStopped || !state.isRunning || this.runToken !== token) {
            finish(null);
            return;
          }

          const cards = document.querySelectorAll(cardSelector);
          const currentCount = cards.length;
          cardCountHistory.push(currentCount);

          if (cardCountHistory.length > maxHistory) cardCountHistory.shift();

          if (
            cardCountHistory.length === maxHistory &&
            new Set(cardCountHistory).size === 1
          ) {
            this.log(`当前页面岗位加载完成（共 ${currentCount} 条），开始筛选`);
            finish(cards);
            return;
          }

          scrollStep();
        };

        this.stopAutoScroll = () => {
          isStopped = true;
          finish(null);
        };

        scrollStep();
      });
    },

    async processJobList(token) {
      if (!state.isRunning || (token !== undefined && this.runToken !== token)) {
        return;
      }

      // 平台风控/上限弹窗前置检测
      const riskPre = this.detectRiskOrLimitModal();
      if (riskPre.hit) {
        this._stopWithAlert(riskPre.message, "error");
        return;
      }

      // 本地每日投递上限前置检测
      ensureDailyApplyCounterFresh();
      if (
        settings.dailyApplyLimit > 0 &&
        state.stats.dailyApplyCount >= settings.dailyApplyLimit
      ) {
        this._stopWithAlert(
          `已达到设置的每日投递上限（${state.stats.dailyApplyCount}/${settings.dailyApplyLimit}），已自动暂停`,
          "warning"
        );
        return;
      }

      const activeStatusFilter =
        Array.isArray(settings.recruiterActivityStatus) &&
        settings.recruiterActivityStatus.length > 0
          ? settings.recruiterActivityStatus
          : ["不限"];

      if (!state.jobList || state.jobList.length === 0) {
        const excludeHeadhunters = settings.excludeHeadhunters;
        const allCards = Array.from(document.querySelectorAll("li.job-card-box"));
        let skippedInclude = 0;
        let skippedExclude = 0;
        let skippedLocation = 0;
        let skippedSalary = 0;
        let decodedFontSalaryCount = 0;
        let unparsedSalaryCount = 0;
        let fontObfuscatedCount = 0;
        let skippedHeadhunter = 0;
        let skippedDeliveredCount = 0;

        state.jobList = allCards.filter((card) => {
          const title =
            card.querySelector(".job-name")?.textContent?.toLowerCase() || "";

          const addressText = (
            card.querySelector(".job-address-desc")?.textContent ||
            card.querySelector(".company-location")?.textContent ||
            card.querySelector(".job-area")?.textContent ||
            ""
          )
            .toLowerCase()
            .trim();

          const headhuntingElement = card.querySelector(".job-tag-icon");
          const altText = headhuntingElement ? headhuntingElement.alt || "" : "";

          const includeMatch =
            state.includeKeywords.length === 0 ||
            matchKeywords(
              title,
              state.includeKeywords,
              state.includeKeywordMatchMode
            );
          if (!includeMatch) {
            skippedInclude++;
            return false;
          }

          const excludeMatch =
            state.excludeKeywords.length === 0 ||
            !matchKeywords(title, state.excludeKeywords, KEYWORD_MATCH_MODES.ANY);
          if (!excludeMatch) {
            skippedExclude++;
            return false;
          }

          const locationMatch =
            state.locationKeywords.length === 0 ||
            matchKeywords(
              addressText,
              state.locationKeywords,
              KEYWORD_MATCH_MODES.ANY
            );
          if (!locationMatch) {
            skippedLocation++;
            return false;
          }

          const cardSalaryInfo = this.getCardSalaryInfo(card);
          const salaryEval = evaluateSalary(cardSalaryInfo.text, cardSalaryInfo.element);
          if (salaryEval.fontDecoded) {
            decodedFontSalaryCount++;
          }
          if (!salaryEval.parsed) {
            unparsedSalaryCount++;
            if (salaryEval.reason === "font_obfuscated") {
              fontObfuscatedCount++;
            }
          }
          if (!salaryEval.pass) {
            skippedSalary++;
            return false;
          }

          const excludeHeadhunterMatch =
            !excludeHeadhunters || !altText.includes("猎头");
          if (!excludeHeadhunterMatch) {
            skippedHeadhunter++;
            return false;
          }

          // 分级防重投预过滤（卡片阶段拿不到 HR 名时绝不误杀，放行进详情页精准判）
          const dedupMode = normalizeDedupMode(settings.dedupMode);
          if (dedupMode !== DEDUP_MODES.OFF) {
            const cardMeta = this.getCardJobMeta(card);
            const cardDup = DeliveredRecordManager.checkDuplicate({
              company: cardMeta.company,
              title: cardMeta.title,
              hrName: cardMeta.hrName,
              jobId: cardMeta.jobId,
              mode: dedupMode,
              companyLimit: settings.dedupCompanyMaxCount,
              cooldownDays: settings.dedupCooldownDays,
              stage: "card",
            });
            if (cardDup.blocked) {
              skippedDeliveredCount++;
              return false;
            }
          }

          return true;
        });

        state.stats.sessionTotalMatched = state.jobList.length;
        UI.updateStatusBar();

        const skipParts = [];
        if (skippedInclude > 0) skipParts.push(`职位名 ${skippedInclude}`);
        if (skippedExclude > 0) skipParts.push(`排除词 ${skippedExclude}`);
        if (skippedLocation > 0) skipParts.push(`城市 ${skippedLocation}`);
        if (skippedSalary > 0) skipParts.push(`薪资 ${skippedSalary}`);
        if (skippedHeadhunter > 0) skipParts.push(`猎头 ${skippedHeadhunter}`);
        if (skippedDeliveredCount > 0)
          skipParts.push(`防重投 ${skippedDeliveredCount}`);

        this.log(
          `扫描 ${allCards.length} 个职位 → 命中 ${state.jobList.length} 个` +
            (skipParts.length ? `（跳过：${skipParts.join(" / ")}）` : ""),
          state.jobList.length > 0 ? "success" : "warn"
        );

        const hasSalaryLimit =
          state.salaryMin > 0 || state.salaryMax > 0 || state.salaryHardMax > 0;
        if (decodedFontSalaryCount > 0 && hasSalaryLimit) {
          this.log(
            `薪资加密字体已自动解码 ${decodedFontSalaryCount} 个职位并参与精准过滤`,
            "success"
          );
        }
        if (unparsedSalaryCount > 0 && hasSalaryLimit) {
          const policyText = state.salaryAllowUnparsed ? "默认放行" : "已跳过";
          const fontNote =
            fontObfuscatedCount > 0
              ? `（含 ${fontObfuscatedCount} 个未知加密字体薪资，建议取消「放行面议/未解析」严防漏投）`
              : "";
          this.log(
            `薪资提示：${unparsedSalaryCount} 个职位为面议/日薪/未解析${fontNote}，已按配置【${policyText}】`,
            "warn"
          );
        }

        if (!state.jobList.length) {
          if (state.locationKeywords.length > 1) {
            this.log(
              "提示：已多选多个城市，请确认 BOSS 页面顶部的城市切换为「全国」或目标城市",
              "warn"
            );
          }
          this.log("没有符合条件的职位，已自动停止", "warn");
          toggleProcess();
          return;
        }
      }

      if (state.currentIndex >= state.jobList.length) {
        this.resetCycle();
        state.jobList = [];
        return;
      }

      // 切卡前清理上一轮可能晚到残留的「留在此页」弹窗
      const leftoverModal = this._findVisibleGreetingStayTarget();
      if (leftoverModal) {
        await this._dismissGreetingModalTarget(leftoverModal);
      }

      const currentCard = state.jobList[state.currentIndex];
      currentCard.scrollIntoView({ behavior: "smooth", block: "center" });
      currentCard.click();

      await this.humanDelay(CONFIG.OPERATION_INTERVAL * 2);
      if (!state.isRunning || (token !== undefined && this.runToken !== token)) {
        return;
      }

      let activeTime = "未知";
      const onlineTag = document.querySelector(".boss-online-tag");
      if (onlineTag && onlineTag.textContent.trim() === "在线") {
        activeTime = "在线";
      } else {
        const activeTimeElement = document.querySelector(".boss-active-time");
        activeTime = activeTimeElement?.textContent?.trim() || "未知";
      }

      const isActiveStatusMatch =
        activeStatusFilter.includes("不限") ||
        activeStatusFilter.includes(activeTime);

      if (!isActiveStatusMatch) {
        this.log(`跳过：招聘者状态 "${activeTime}"`);
        state.currentIndex++;
        UI.updateStatusBar();
        return;
      }

      // 详情级薪资兜底校验（仅读取右侧当前详情薪资，绝不误读左侧首张卡片）
      const detailSalaryInfo = Core.getDetailSalaryInfo();
      const detailSalaryEval = detailSalaryInfo.text
        ? evaluateSalary(detailSalaryInfo.text, detailSalaryInfo.element)
        : null;
      const detailSalary =
        (detailSalaryEval && detailSalaryEval.decodedText) || detailSalaryInfo.text || "";
      if (detailSalaryEval && !detailSalaryEval.pass) {
        const reasonText =
          detailSalaryEval.reason === "above_hard_max"
            ? `超出岗位最高封顶(≤${state.salaryHardMax}K)`
            : detailSalaryEval.reason === "above_max"
              ? `超出期望上限(${state.salaryMax}K)`
              : detailSalaryEval.reason === "below_min"
                ? `低于期望下限(${state.salaryMin}K)`
                : "未解析且未开启放行";
        this.log(`跳过：详情薪资 "${detailSalary}" ${reasonText}`);
        state.currentIndex++;
        UI.updateStatusBar();
        return;
      }

      // 详情级信息提取与分级防重校验（先看 BOSS 按钮是否全新会话，再按精准策略判断）
      const currentCardMeta = this.getCardJobMeta(currentCard);
      const detailCompany = (
        (await Core.getCurrentCompanyName()) ||
        currentCardMeta.company ||
        ""
      ).trim();
      const detailTitle = Core.getPositionName() || currentCardMeta.title || "未知职位";
      const detailLocation = Core.getJobLocation() || "";
      const detailHrName = Core.getDetailHrName() || currentCardMeta.hrName || "";
      const detailJobId = Core.getDetailJobId() || currentCardMeta.jobId || "";

      state.currentIndex++;
      UI.updateStatusBar();

      const chatBtn = document.querySelector("a.op-btn-chat");
      if (!chatBtn) {
        this.log(`跳过：未找到沟通按钮（${detailTitle} @ ${detailCompany || "未知公司"}）`);
        return;
      }

      const btnText = chatBtn.textContent.trim();
      if (btnText !== "立即沟通") {
        this.log(
          `跳过（${btnText || "已沟通"}）：${detailTitle} @ ${detailCompany || "未知公司"}${detailHrName ? `（HR: ${detailHrName}）` : ""}`
        );
        return;
      }

      const activeDedupMode = normalizeDedupMode(settings.dedupMode);
      if (activeDedupMode !== DEDUP_MODES.OFF && detailCompany) {
        const detailDup = DeliveredRecordManager.checkDuplicate({
          company: detailCompany,
          title: detailTitle,
          hrName: detailHrName,
          jobId: detailJobId,
          mode: activeDedupMode,
          companyLimit: settings.dedupCompanyMaxCount,
          cooldownDays: settings.dedupCooldownDays,
          stage: "detail",
        });
        if (detailDup.blocked) {
          this.log(
            DeliveredRecordManager.formatBlockReason(detailDup, {
              company: detailCompany,
              title: detailTitle,
              hrName: detailHrName,
              companyLimit: settings.dedupCompanyMaxCount,
            })
          );
          return;
        }
      }

      this.log(
        `正在沟通 [${state.currentIndex}/${state.jobList.length}]：${detailTitle} · ${detailSalary || "薪资未知"} @ ${detailCompany || "未知公司"}${detailHrName ? `（HR: ${detailHrName} · ${activeTime}）` : `（${activeTime}）`}`
      );

      // 暂存当前职位上下文队列（最多 20 条，支持连投多岗位不覆盖/不串 JD）
      try {
        const storageKey = CONFIG.STORAGE_KEYS.PENDING_JOB_CONTEXT;
        let queue = [];
        try {
          const parsed = JSON.parse(localStorage.getItem(storageKey) || "[]");
          if (Array.isArray(parsed)) queue = parsed;
          else if (parsed && typeof parsed === "object" && parsed.jd) queue = [parsed];
        } catch (_) {}
        const now = Date.now();
        queue = queue.filter(
          (item) =>
            item &&
            item.jd &&
            now - (item.ts || 0) <= CONFIG.PENDING_JOB_CONTEXT_TTL_MS
        );
        queue.push({
          title: detailTitle,
          company: detailCompany,
          salary: detailSalary,
          jd: Core.getJobDescription(),
          ts: now,
        });
        if (queue.length > 20) {
          queue = queue.slice(-20);
        }
        localStorage.setItem(storageKey, JSON.stringify(queue));
      } catch (e) {
        this.log(`暂存职位上下文出错（不影响主流程）: ${e.message}`);
      }

      chatBtn.click();
      await this.handleGreetingModal();

      // 点击后再次检测是否触发平台上限或安全验证
      const riskAfter = this.detectRiskOrLimitModal();
      if (riskAfter.hit) {
        this._stopWithAlert(riskAfter.message, "error");
        return;
      }

      // 列表页投递即刻落盘已投递记录 + 累计今日投递计数（不再依赖必须打开聊天页）
      try {
        const hrName = detailHrName || Core.getDetailHrName();
        DeliveredRecordManager.addRecord({
          title: detailTitle,
          company: detailCompany,
          salary: detailSalary,
          location: detailLocation,
          hrName,
          jobId: detailJobId,
        });
        incrementDailyApplyCounter();
        if (typeof refreshDeliveredRecordsView === "function") {
          refreshDeliveredRecordsView();
        }
      } catch (e) {
        this.log(`记录投递信息出错: ${e.message}`);
      }
    },

    _isElementVisible(el) {
      if (!el || !el.isConnected) return false;
      try {
        const style = window.getComputedStyle(el);
        if (
          style.display === "none" ||
          style.visibility === "hidden" ||
          Number(style.opacity) === 0
        ) {
          return false;
        }
        const rect = el.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0;
      } catch (_) {
        return false;
      }
    },

    /**
     * 查找当前屏幕上真实可见的「留在此页」按钮（兼容 BOSS 多版本弹窗 DOM，跳过隐藏旧弹窗）
     * @returns {{ button: Element, dialog: Element|null, isCloseFallback: boolean } | null}
     */
    _findVisibleGreetingStayTarget() {
      const ownPanelSelector =
        "#boss-pro-panel, #boss-settings-dialog, #boss-delivered-dialog";
      const stayTextPattern = /^(留在此页|留在当前页|继续浏览|留在当前页面)$/;

      const dialogSelectors = [
        ".greet-boss-dialog",
        ".dialog-wrap",
        ".boss-popup__wrapper",
        ".boss-layer__wrapper",
        ".dialog-container",
        "[class*='greet-boss']",
        "[class*='dialog-wrap']",
        "[class*='popup-wrapper']",
      ].join(",");

      // 1. 优先在当前可见的弹窗容器内查找「留在此页」按钮
      const dialogs = Array.from(document.querySelectorAll(dialogSelectors)).filter(
        (d) => !d.closest(ownPanelSelector) && this._isElementVisible(d)
      );

      for (const dialog of dialogs) {
        const clickable = Array.from(
          dialog.querySelectorAll(
            ".default-btn.cancel-btn, .cancel-btn, .btn-cancel, .btn-outline, a, button, [role='button'], span"
          )
        );
        const exact = clickable.find((el) => {
          if (el.closest(ownPanelSelector) || !this._isElementVisible(el)) {
            return false;
          }
          const text = (el.textContent || "").replace(/\s+/g, "").trim();
          return stayTextPattern.test(text);
        });
        if (exact) {
          return { button: exact, dialog, isCloseFallback: false };
        }
      }

      // 2. 全局兜底：不限定父容器，匹配所有可见的按钮/链接
      const globalCandidates = Array.from(
        document.querySelectorAll(
          ".default-btn.cancel-btn, .cancel-btn, .btn-cancel, .btn-outline, a.default-btn, button.default-btn, a, button"
        )
      );
      for (const el of globalCandidates) {
        if (el.closest(ownPanelSelector) || !this._isElementVisible(el)) continue;
        const text = (el.textContent || "").replace(/\s+/g, "").trim();
        if (stayTextPattern.test(text)) {
          return {
            button: el,
            dialog: el.closest(dialogSelectors) || null,
            isCloseFallback: false,
          };
        }
      }

      // 3. 兜底关闭按钮：仅当可见弹窗明确是沟通成功提示框时点击右上角关闭图标
      for (const dialog of dialogs) {
        const dialogText = (dialog.textContent || "").replace(/\s+/g, " ").trim();
        if (/已向.*发送|立即沟通|继续沟通|去聊天|沟通已发起/.test(dialogText)) {
          const closeBtn = Array.from(
            dialog.querySelectorAll(
              ".icon-close, .close, .boss-popup__close, .dialog-close, [class*='close']"
            )
          ).find((el) => this._isElementVisible(el));
          if (closeBtn) {
            return { button: closeBtn, dialog, isCloseFallback: true };
          }
        }
      }

      return null;
    },

    /**
     * 尝试多种点击方式关闭「留在此页」弹窗，并验证是否真正消失，避免一直悬停
     */
    async _dismissGreetingModalTarget(target) {
      if (!target || !target.button) return false;
      const btn = target.button;

      for (let attempt = 0; attempt < 3; attempt++) {
        if (!this._isElementVisible(btn)) return true;

        try {
          if (attempt === 0) {
            btn.click();
          } else if (attempt === 1) {
            await this.simulateClick(btn);
          } else {
            const parentClickable = btn.closest(
              "a, button, .cancel-btn, .default-btn"
            );
            if (parentClickable && parentClickable !== btn) {
              parentClickable.click();
            } else {
              btn.click();
            }
          }
          if (typeof btn.blur === "function") btn.blur();
          btn.dispatchEvent(new MouseEvent("mouseleave", { bubbles: true }));
        } catch (_) {}

        await this.delay(380);
        if (!this._isElementVisible(btn)) {
          return true;
        }
      }

      // 按钮点击仍未关闭时，兜底点同弹窗右上角关闭按钮或派发 Escape
      if (target.dialog && !target.isCloseFallback) {
        const closeBtn = Array.from(
          target.dialog.querySelectorAll(
            ".icon-close, .close, .boss-popup__close, .dialog-close, [class*='close']"
          )
        ).find((el) => this._isElementVisible(el));
        if (closeBtn) {
          closeBtn.click();
          await this.delay(350);
          if (!this._isElementVisible(target.dialog)) return true;
        }
      }

      try {
        document.dispatchEvent(
          new KeyboardEvent("keydown", {
            key: "Escape",
            code: "Escape",
            keyCode: 27,
            which: 27,
            bubbles: true,
          })
        );
        await this.delay(250);
      } catch (_) {}

      return !this._isElementVisible(btn);
    },

    /**
     * 轮询等待「留在此页」弹窗出现并立即拟人点击关闭（最多等待 6 秒，避免死等或漏检）
     */
    async handleGreetingModal(maxWaitMs = 6000) {
      const startTime = Date.now();
      const pollInterval = 250;

      while (Date.now() - startTime < maxWaitMs) {
        if (!state.isRunning) return false;

        // 遇到平台上限或安全验证弹窗时立刻退出，交由风控检测处理
        if (this.detectRiskOrLimitModal().hit) {
          return false;
        }

        const target = this._findVisibleGreetingStayTarget();
        if (target) {
          await this.humanDelay(480);
          const closed = await this._dismissGreetingModalTarget(target);
          if (closed) {
            await this.humanDelay(CONFIG.OPERATION_INTERVAL * 0.9);
            return true;
          }
          this.log("检测到「留在此页」弹窗但未能自动关闭，将在下一轮重试", "warn");
          return false;
        }

        // 若已等待超过 1.8 秒且沟通按钮已变为「继续沟通」（静默成功无弹窗），提前结束
        if (Date.now() - startTime >= 1800) {
          const chatBtn = document.querySelector("a.op-btn-chat");
          if (chatBtn && chatBtn.textContent.trim() === "继续沟通") {
            await this.humanDelay(CONFIG.OPERATION_INTERVAL * 0.6);
            return true;
          }
        }

        await this.delay(pollInterval);
      }

      return false;
    },

    _seenListPreviews: new Map(),
    _messageDebounceTimer: null,
    _reprocessTimer: null,
    _pendingReprocess: false,
    _initialActiveChecked: false,
    _conversationLockChain: Promise.resolve(),
    _conversationBusy: false,

    getChatSpeedProfile() {
      const mode = state.settings.chatSpeedMode || "balanced";
      return (
        CONFIG.CHAT.SPEED_PROFILES[mode] ||
        CONFIG.CHAT.SPEED_PROFILES.balanced
      );
    },

    /**
     * 全局会话串行互斥锁（彻底根治 P0-1：主循环与 MutationObserver 并发重发）
     */
    withConversationLock(fn) {
      const next = this._conversationLockChain
        .catch(() => {})
        .then(async () => {
          this._conversationBusy = true;
          try {
            return await fn();
          } finally {
            this._conversationBusy = false;
          }
        });
      this._conversationLockChain = next;
      return next;
    },

    resetChatEngineState() {
      this._seenListPreviews = new Map();
      this._pendingReprocess = false;
      this._initialActiveChecked = false;
      this.currentMonitoredHR = null;
      this._observedContainer = null;
      this.resetMessageState();
      this.clearMessageObserver();
    },

    clearMessageObserver() {
      if (this._messageDebounceTimer) {
        clearTimeout(this._messageDebounceTimer);
        this._messageDebounceTimer = null;
      }
      if (this._reprocessTimer) {
        clearTimeout(this._reprocessTimer);
        this._reprocessTimer = null;
      }
      if (this.messageObserver) {
        try {
          this.messageObserver.disconnect();
        } catch (_) {}
        this.messageObserver = null;
      }
      this._observedContainer = null;
    },

    getUserListScrollContainer() {
      const selectors = [
        ".user-list-content",
        ".chat-user .user-list",
        ".friend-list-wrap",
        '[class*="user-list-content"]',
      ];
      for (const sel of selectors) {
        const el = document.querySelector(sel);
        if (el && el.isConnected) return el;
      }
      return null;
    },

    /**
     * 解析左侧联系人列表所有可见会话项（兼容 BOSS 多版本 DOM）
     */
    getChatListItems() {
      const rawNodes = Array.from(
        document.querySelectorAll(
          'ul[role="group"] li[role="listitem"], .user-list-content li[role="listitem"], .user-list-content li.friend-item, .user-list li'
        )
      );

      const seenEls = new Set();
      const items = [];

      for (const li of rawNodes) {
        if (!li || seenEls.has(li)) continue;
        seenEls.add(li);

        const contentWrap =
          li.querySelector(".friend-content-warp") ||
          li.querySelector(".friend-content") ||
          li.querySelector(".name-box") ||
          li.querySelector(".title-box");
        if (!contentWrap && !li.querySelector(".name-text, .figure")) {
          continue;
        }

        const uid = (
          li.getAttribute("data-uid") ||
          li.getAttribute("data-friend-id") ||
          li.getAttribute("data-id") ||
          li.dataset?.uid ||
          li.dataset?.friendId ||
          li.dataset?.id ||
          ""
        ).trim();

        const nameEl =
          li.querySelector(".name-text") ||
          li.querySelector(".name-box span:first-child") ||
          li.querySelector(".title-box .name");
        const companyEl =
          li.querySelector(".name-box span:nth-child(2)") ||
          li.querySelector(".name-box .company") ||
          li.querySelector(".company-name");
        const jobEl =
          li.querySelector(".position-name") ||
          li.querySelector(".job-name") ||
          li.querySelector(".title-box .job");
        const previewEl =
          li.querySelector(".last-msg-text") ||
          li.querySelector(".msg-text") ||
          li.querySelector(".last-msg .text") ||
          li.querySelector(".last-msg") ||
          li.querySelector(".gray");

        const hrName = ChatIntentAnalyzer.normalizeText(nameEl?.textContent || "");
        let company = ChatIntentAnalyzer.normalizeText(companyEl?.textContent || "");
        if (company.includes("·")) {
          company = company.split("·")[0].trim();
        }
        const jobTitle = ChatIntentAnalyzer.normalizeText(jobEl?.textContent || "");
        const preview = ChatIntentAnalyzer.normalizeText(previewEl?.textContent || "");

        if (!hrName && !company && !uid) continue;

        // 解析未读红点/角标数量
        let unreadCount = 0;
        const badgeSelectors = [
          ".notice-badge",
          ".badge-count",
          ".unread-num",
          ".msg-badge",
          ".figure .badge",
          "[class*='notice-badge']",
          "[class*='unread']",
          "[class*='badge-count']",
        ];
        for (const bSel of badgeSelectors) {
          const badge = li.querySelector(bSel);
          if (!badge) continue;
          const style = window.getComputedStyle(badge);
          if (
            style.display === "none" ||
            style.visibility === "hidden" ||
            Number(style.opacity) === 0
          ) {
            continue;
          }
          const bText = (badge.textContent || "").trim();
          const numMatch = bText.match(/\d+/);
          if (numMatch) {
            const parsed = parseInt(numMatch[0], 10);
            if (parsed > 0) {
              unreadCount = parsed;
              break;
            }
          } else {
            // 纯红点无数字，确认尺寸大于 0
            const rect = badge.getBoundingClientRect();
            if (rect.width > 0 && rect.height > 0) {
              unreadCount = 1;
              break;
            }
          }
        }

        const isActive =
          li.classList.contains("selected") ||
          li.classList.contains("active") ||
          li.classList.contains("cur") ||
          li.classList.contains("current") ||
          li.getAttribute("aria-selected") === "true" ||
          Boolean(
            li.querySelector(
              ".friend-content.selected, .friend-content-warp.selected, .selected, .active, .cur, .current"
            )
          );

        // 优先点击 .figure（BOSS 直聘桌面版最稳定触发切会话的节点，避开右侧悬浮操作区）
        const clickTarget =
          li.querySelector(".figure") ||
          li.querySelector(".friend-content-warp") ||
          li.querySelector(".friend-content") ||
          li;

        const sessionIds = ChatSessionManager.buildIdentifiers({
          uid,
          hrName,
          company,
          jobTitle,
        });

        items.push({
          element: li,
          clickTarget,
          uid,
          hrName: hrName || "未知",
          company,
          jobTitle,
          preview,
          previewSig: ChatIntentAnalyzer.normalizeText(preview),
          unreadCount,
          isActive,
          key: sessionIds.primaryKey,
          sessionIds,
        });
      }

      return items;
    },

    hasAnyUnreadChatItem() {
      const items = this.getChatListItems();
      return items.some((item) => {
        if (item.unreadCount <= 0) return false;
        const existing = ChatSessionManager.findSession(item);
        if (settings.autoSkipRejected && existing && existing.rejected) return false;
        if (
          settings.onlyFollowUpUserInitiated &&
          existing &&
          existing.initiator === "hr" &&
          !existing.introSent
        ) {
          return false;
        }
        return true;
      });
    },

    /**
     * 仅从右侧聊天主窗口 DOM 读取头部信息（绝不回退左侧选中项，用于切换校验防止旧选中干扰）
     */
    getRightPaneHeaderInfo() {
      const hrNameSelectors = [
        ".chat-conversation .top-info .base-info .name",
        ".chat-conversation .top-info .base-info .name-text",
        ".chat-conversation .top-info .base-info .name-box",
        ".chat-conversation .top-info .base-info span:first-child",
        ".chat-conversation .base-info .name",
        ".chat-conversation .base-info .name-text",
        ".chat-conversation .base-info .name-box",
        ".chat-conversation .base-info span:first-child",
        ".chat-record .top-info .base-info .name",
        ".chat-record .top-info .base-info span:first-child",
        ".chat-record .base-info .name",
        ".chat-record .base-info span:first-child",
        ".chat-conversation .user-info .name",
        ".chat-conversation .user-info span:first-child",
        ".chat-conversation .boss-info .name",
        ".chat-conversation .top-info .name",
        ".chat-conversation .name-box .name-text",
        ".chat-conversation .boss-name",
        ".conversation-hd .name",
        ".top-info .base-info span:first-child",
        ".top-info .name",
      ];
      const companySelectors = [
        ".chat-conversation .top-info .base-info .company",
        ".chat-conversation .top-info .base-info span:nth-child(2)",
        ".chat-conversation .base-info .company",
        ".chat-conversation .base-info .base-title",
        ".chat-conversation .base-info span:nth-child(2)",
        ".chat-record .base-info .company",
        ".chat-record .base-info span:nth-child(2)",
        ".chat-conversation .top-info .company",
        ".chat-conversation .name-box span:nth-child(2)",
        ".chat-conversation .boss-info-attr",
        ".top-info .base-info span:nth-child(2)",
      ];
      const jobSelectors = [
        ".chat-conversation .position-name",
        ".chat-position-content .position-name",
        '[class*="position-content"] .position-name',
        ".position-name",
      ];
      const salarySelectors = [
        ".chat-conversation .salary",
        ".chat-position-content .salary",
        '[class*="position-content"] .salary',
      ];
      const rawHeaderContainerSelectors = [
        ".chat-conversation .top-info",
        ".chat-record .top-info",
        ".chat-conversation .base-info",
        ".chat-record .base-info",
        ".chat-conversation .user-info",
        ".chat-conversation .conversation-hd",
        ".top-info",
      ];

      const pickFirstText = (selectors) => {
        for (const sel of selectors) {
          const el = document.querySelector(sel);
          if (el && el.isConnected) {
            const t = ChatIntentAnalyzer.normalizeText(el.textContent || "");
            if (t) return t;
          }
        }
        return "";
      };

      let hrName = pickFirstText(hrNameSelectors);
      let company = pickFirstText(companySelectors);
      if (company.includes("·")) {
        company = company.split("·")[0].trim();
      }
      const jobTitle = pickFirstText(jobSelectors);
      const salary = pickFirstText(salarySelectors);
      const rawHeaderText = pickFirstText(rawHeaderContainerSelectors);

      return { hrName, company, jobTitle, salary, rawHeaderText };
    },

    /**
     * 读取当前激活聊天窗口头部的 HR 姓名、公司、岗位名和薪资（右侧缺失时回退左侧选中项）
     */
    getActiveChatHeaderInfo() {
      const right = this.getRightPaneHeaderInfo();
      let { hrName, company, jobTitle, salary, rawHeaderText } = right;

      if (!hrName || !company) {
        const activeItem = this.getChatListItems().find((i) => i.isActive);
        if (activeItem) {
          if (!hrName) hrName = activeItem.hrName;
          if (!company) company = activeItem.company;
        }
      }

      return { hrName, company, jobTitle, salary, rawHeaderText };
    },

    /**
     * 安全切换到目标联系人并校验右侧聊天窗口同步完成（兼容 BOSS 多版本 DOM，杜绝发错对象）
     */
    async switchToChatItem(item, token) {
      if (!item || !item.element || !item.element.isConnected) return false;
      if (!state.isRunning || this.runToken !== token) return false;

      const targetName = (item.hrName || "").toLowerCase();
      const hasTargetName = Boolean(targetName && targetName !== "未知");

      const checkRightPaneMatch = () => {
        const right = this.getRightPaneHeaderInfo();
        const container = HRInteractionManager.getChatListContainer();
        if (!container) {
          return { matched: false, conflict: false, right, container: null };
        }
        const rName = (right.hrName || "").toLowerCase();
        const rRaw = (right.rawHeaderText || "").toLowerCase();

        if (hasTargetName) {
          if (
            (rName &&
              (rName === targetName ||
                rName.includes(targetName) ||
                targetName.includes(rName))) ||
            (rRaw && rRaw.includes(targetName))
          ) {
            return { matched: true, conflict: false, right, container };
          }
          // 右侧头部明确读取到了另一个 HR 的名字且整段头部也不含目标名 -> 确定还没切过来
          if (rName) {
            return { matched: false, conflict: true, right, container };
          }
        }
        return { matched: false, conflict: false, right, container };
      };

      // 若已经在当前目标窗口且右侧容器确认匹配，直接清缓存复用
      if (item.isActive && checkRightPaneMatch().matched) {
        DOMCache.clear();
        return true;
      }

      // 切人前先断开旧会话的实时监听，杜绝切换瞬间把 B 窗口当 A 处理（P0-1）
      this.clearMessageObserver();

      const prevContainer = HRInteractionManager.getChatListContainer();
      const prevMsgSnapshot = prevContainer
        ? `${prevContainer.children.length}:${(prevContainer.lastElementChild?.textContent || "").slice(0, 40)}`
        : "";
      const prevPosition = this.getPositionName() || "";

      const triggerClick = async (useNativeFallback = false) => {
        const targetEl =
          item.element.querySelector(".figure") ||
          item.clickTarget ||
          item.element;
        if (useNativeFallback) {
          try {
            if (typeof targetEl.click === "function") targetEl.click();
            const wrap = item.element.querySelector(".friend-content-warp, .friend-content");
            if (wrap && wrap !== targetEl && typeof wrap.click === "function") {
              wrap.click();
            }
            if (item.element !== targetEl && typeof item.element.click === "function") {
              item.element.click();
            }
          } catch (_) {}
        } else {
          await this.simulateClick(targetEl);
        }
      };

      try {
        if (typeof item.element.scrollIntoView === "function") {
          item.element.scrollIntoView({ behavior: "auto", block: "nearest" });
        }
      } catch (_) {}

      await triggerClick(false);

      const start = Date.now();
      const timeout = CONFIG.CHAT.SWITCH_CHAT_TIMEOUT_MS || 3500;
      let switched = false;
      let retriedNative = false;
      let lastCheck = { right: {}, container: null };
      let lastNowActive = false;

      const speedProfile = this.getChatSpeedProfile();
      while (Date.now() - start < timeout) {
        if (!state.isRunning || this.runToken !== token) return false;
        await this.delay(speedProfile.switchPollStepMs);

        const elapsed = Date.now() - start;
        const check = checkRightPaneMatch();
        lastCheck = check;

        const nowActive =
          item.element.classList.contains("selected") ||
          item.element.classList.contains("active") ||
          item.element.classList.contains("cur") ||
          item.element.classList.contains("current") ||
          item.element.getAttribute("aria-selected") === "true" ||
          Boolean(
            item.element.querySelector(
              ".friend-content.selected, .friend-content-warp.selected, .selected, .active, .cur, .current"
            )
          );
        lastNowActive = nowActive;

        // 1. 右侧头部直接匹配目标 HR 姓名 -> 最高置信度确认切换成功
        if (check.matched) {
          switched = true;
          break;
        }

        // 超过 600ms 仍未切过去，自动补发一次原生 click 兜底（兼容不同层级 Vue 事件绑定）
        if (!retriedNative && elapsed >= 600) {
          retriedNative = true;
          await triggerClick(true);
          continue;
        }

        if (!check.container) continue;

        // 2. 右侧头部明确是另一位 HR -> 绝不放行（防止发错对象）
        if (check.conflict) {
          continue;
        }

        // 3. 右侧头部无法读到姓名（页面 DOM 改版兜底）：依赖选中态或消息/岗位实质变化确认
        const curMsgSnapshot = `${check.container.children.length}:${(check.container.lastElementChild?.textContent || "").slice(0, 40)}`;
        const msgChanged = curMsgSnapshot !== prevMsgSnapshot;
        const posChanged = Boolean(
          this.getPositionName() && this.getPositionName() !== prevPosition
        );

        if (
          (nowActive && (msgChanged || posChanged || elapsed >= 700)) ||
          (!hasTargetName && msgChanged) ||
          (elapsed >= 1200 && (msgChanged || posChanged))
        ) {
          switched = true;
          break;
        }
      }

      DOMCache.clear();

      if (!switched) {
        const rightTitle =
          lastCheck.right?.hrName ||
          (lastCheck.right?.rawHeaderText || "").slice(0, 24) ||
          "未读到";
        this.log(
          `切换会话超时（${item.hrName}${item.company ? " @ " + item.company : ""}｜右侧头部:${rightTitle}｜容器:${Boolean(lastCheck.container)}｜选中:${lastNowActive}），为避免发错消息已跳过`,
          "warn"
        );
        // 超时补挂当前激活会话监听，避免 Observer 空窗（修复 P1-1）
        const activeFallback = this.getChatListItems().find((i) => i.isActive);
        if (activeFallback && state.isRunning && this.runToken === token) {
          await this.setupMessageObserver(activeFallback, token);
        }
        return false;
      }

      // 智能等待右侧消息列表真正渲染就绪：网速快时按 switchSettleMs 立刻放行，慢网自动多等至最多 900ms，避免未加载完就判空闪切
      const settleStart = Date.now();
      const minSettle = speedProfile.switchSettleMs || 320;
      const maxWaitMsgs = Math.max(minSettle, 900);
      while (Date.now() - settleStart < maxWaitMsgs) {
        if (!state.isRunning || this.runToken !== token) return false;
        const elapsedSettle = Date.now() - settleStart;
        const liveContainer = HRInteractionManager.getChatListContainer();
        const curSnap = liveContainer
          ? `${liveContainer.children.length}:${(liveContainer.lastElementChild?.textContent || "").slice(0, 40)}`
          : "";
        const hasRenderedMsgs = Boolean(liveContainer && liveContainer.children.length > 0);
        if (
          elapsedSettle >= minSettle &&
          ((hasRenderedMsgs && curSnap !== prevMsgSnapshot) ||
            (hasRenderedMsgs && elapsedSettle >= minSettle + 160))
        ) {
          break;
        }
        await this.delay(60);
      }
      return state.isRunning && this.runToken === token;
    },

    /**
     * 在左侧聊天列表每一项上渲染直观的彩色状态徽章（✅ 已发模板 / 📄 已发简历 / 🚫 已拒绝 / 👋 HR发起）
     * 同时写入 data-bh-mark 属性；仅在状态变化时更新 DOM，零性能抖动，且不污染 .name-box 文本解析
     */
    decorateChatListItems(items = []) {
      if (!Array.isArray(items) || items.length === 0) return;
      for (const item of items) {
        const li = item && item.element;
        if (!li || !li.isConnected) continue;
        const session = ChatSessionManager.findSession(item);
        let markKey = "";
        let badgeText = "";
        let badgeBg = "";
        let badgeColor = "";
        let badgeBorder = "";

        if (session && session.rejected) {
          markKey = "rejected";
          badgeText = "🚫 已拒绝";
          badgeBg = "#fef2f2";
          badgeColor = "#b91c1c";
          badgeBorder = "#fecaca";
        } else if (session && session.resumeSent && session.introSent) {
          markKey = "intro_resume";
          badgeText = "✅ 已发·已简历";
          badgeBg = "#eff6ff";
          badgeColor = "#1d4ed8";
          badgeBorder = "#bfdbfe";
        } else if (session && session.resumeSent) {
          markKey = "resume";
          badgeText = "📄 已发简历";
          badgeBg = "#eff6ff";
          badgeColor = "#1d4ed8";
          badgeBorder = "#bfdbfe";
        } else if (session && session.introSent) {
          markKey = "intro";
          badgeText = "✅ 已发模板";
          badgeBg = "#ecfdf5";
          badgeColor = "#047857";
          badgeBorder = "#a7f3d0";
        } else if (session && session.initiator === "hr") {
          markKey = "hr_init";
          badgeText = "👋 HR发起";
          badgeBg = "#fff7ed";
          badgeColor = "#c2410c";
          badgeBorder = "#fed7aa";
        }

        const prevMark = li.getAttribute("data-bh-mark") || "";
        if (prevMark === markKey) continue;

        if (!markKey) {
          li.removeAttribute("data-bh-mark");
          const oldBadge = li.querySelector(".bh-session-badge");
          if (oldBadge && oldBadge.parentNode) oldBadge.parentNode.removeChild(oldBadge);
          continue;
        }

        li.setAttribute("data-bh-mark", markKey);
        const host =
          li.querySelector(".friend-content-warp") ||
          li.querySelector(".friend-content") ||
          li;
        if (!host) continue;
        try {
          if (host.style && (!host.style.position || host.style.position === "static")) {
            host.style.position = "relative";
          }
        } catch (_) {}

        let badge = host.querySelector(".bh-session-badge");
        if (!badge) {
          badge = document.createElement("div");
          badge.className = "bh-session-badge";
          badge.style.cssText =
            "position:absolute;right:8px;top:6px;font-size:10px;line-height:1.25;padding:1px 6px;border-radius:999px;pointer-events:none;z-index:2;font-weight:600;white-space:nowrap;";
          host.appendChild(badge);
        }
        badge.textContent = badgeText;
        badge.style.background = badgeBg;
        badge.style.color = badgeColor;
        badge.style.border = `1px solid ${badgeBorder}`;
      }
    },

    /**
     * 判断左侧列表预览文本是否属于我方刚发出的模板/简历消息（防止“自己发完引起预览变动 -> 回马枪重扫”）
     */
    _isOwnSentPreview(previewText) {
      const norm = ChatIntentAnalyzer.normalizeForMatch(previewText || "");
      if (!norm) return false;
      if (/附件简历已发送|我的附件简历|我想要一份您的简历|图片/.test(previewText || "")) {
        return true;
      }
      const list = state.settings.greetingsList || [];
      for (const g of list) {
        const gNorm = ChatIntentAnalyzer.normalizeForMatch(
          typeof g === "string" ? g : g && g.content
        );
        if (!gNorm) continue;
        if (
          norm === gNorm ||
          (norm.length >= 6 && gNorm.includes(norm)) ||
          (gNorm.length >= 8 && norm.includes(gNorm.slice(0, 12)))
        ) {
          return true;
        }
      }
      return false;
    },

    /**
     * 处理完单个会话后，立即把左侧列表最新的实际预览文本同步到内存基线与持久化记录，杜绝回马枪重扫
     */
    _syncPostActionPreview(item, res) {
      if (!item) return;
      const freshItems = this.getChatListItems();
      const fresh =
        freshItems.find((i) => i.key === item.key) ||
        (item.uid ? freshItems.find((i) => i.uid === item.uid) : null);
      const latestPreview = fresh ? fresh.previewSig : item.previewSig;
      this._seenListPreviews.set(item.key, latestPreview);
      if (fresh && fresh.key !== item.key) {
        this._seenListPreviews.set(fresh.key, latestPreview);
      }
      const targetSession =
        (res && res.session) || ChatSessionManager.findSession(fresh || item);
      if (targetSession && targetSession.key && latestPreview) {
        ChatSessionManager.update(targetSession.key, {
          lastPreviewSig: latestPreview,
        });
      }
      this.decorateChatListItems(fresh ? [fresh] : [item]);
    },

    /**
     * 检测列表最顶部是否有最新未处理消息（刚冒出的我方新打招呼，或新的未读红点），用于实时抢占优先处理
     */
    _hasTopPriorityInterrupt(excludeKey = "") {
      const latestItems = this.getChatListItems();
      if (latestItems.length === 0) return false;
      const topSlice = latestItems.slice(0, 8);
      for (const it of topSlice) {
        if (excludeKey && it.key === excludeKey) continue;
        const existing = ChatSessionManager.findSession(it);
        if (existing && existing.rejected && settings.autoSkipRejected) continue;
        if (
          existing &&
          existing.initiator === "hr" &&
          !existing.introSent &&
          settings.onlyFollowUpUserInitiated
        ) {
          continue;
        }
        if (it.unreadCount > 0) return true;
        const seen = this._seenListPreviews.get(it.key);
        if (seen === undefined && (!existing || !existing.introSent)) {
          return true;
        }
      }
      return false;
    },

    /**
     * 判断该会话在自动轮询中是否需要点击进去检查（零无效点击预过滤：已打标会话无新回复直接跳过）
     */
    _shouldInspectInPoll(item) {
      const existing = ChatSessionManager.findSession(item);

      // 1. 已明确拒绝：若开启了自动跳过拒绝，直接静默跳过（但若该会话切换了明显不同的新职位名则允许进入复检）
      if (existing && existing.rejected && settings.autoSkipRejected) {
        const oldJob = ChatSessionManager._norm(existing.jobTitle);
        const curJob = ChatSessionManager._norm(item.jobTitle);
        const switchedToDifferentJob = Boolean(
          oldJob &&
            curJob &&
            oldJob !== curJob &&
            !oldJob.includes(curJob) &&
            !curJob.includes(oldJob)
        );
        if (!switchedToDifferentJob) {
          return { inspect: false, reason: "rejected" };
        }
      }

      // 1.5 已识别为 HR 主动打招呼（非我方先发起）：零点击直接跳过
      if (
        existing &&
        existing.initiator === "hr" &&
        !existing.introSent &&
        settings.onlyFollowUpUserInitiated
      ) {
        return { inspect: false, reason: "hr_initiated" };
      }

      // 2. 有未读红点：最高优先检查（可能是对方要简历或拒绝）
      if (item.unreadCount > 0) {
        return { inspect: true, reason: "unread" };
      }

      // 3. 尚未发送过附带自我介绍的新会话 -> 必须检查
      if (!existing || !existing.introSent) {
        if (settings.autoSendIntro || settings.autoSendResumeOnRequest) {
          return { inspect: true, reason: "need_intro" };
        }
      }

      // 4. 已发过模板的会话：仅当预览文本切实变成「非我方模板」的新内容时才复查，绝不对自己发出的模板回马枪
      if (
        existing &&
        item.previewSig &&
        existing.lastPreviewSig &&
        item.previewSig !== existing.lastPreviewSig &&
        !this._isOwnSentPreview(item.previewSig)
      ) {
        return { inspect: true, reason: "preview_changed" };
      }

      // 5. 预览文本疑似包含“简历”且还没发过简历（且非我方已发送简历提示） -> 立即检查
      if (
        existing &&
        !existing.resumeSent &&
        settings.autoSendResumeOnRequest &&
        /简历|cv|resume|附件/i.test(item.previewSig) &&
        !this._isOwnSentPreview(item.previewSig)
      ) {
        return { inspect: true, reason: "preview_resume_hint" };
      }

      // 6. 已有记录且上次从未记过 previewSig -> 检查一次建立基线
      if (existing && !existing.lastPreviewSig && existing.lastCheckedAt === 0) {
        return { inspect: true, reason: "baseline" };
      }

      return { inspect: false, reason: "idle_no_change" };
    },

    /**
     * 聊天页主调度入口：彻底分流「仅新消息」与「自动轮询」双模式
     */
    async handleChatPage(token) {
      if (!state.isRunning || this.runToken !== token) return;

      const risk = this.detectRiskOrLimitModal();
      if (risk.hit) {
        this._stopWithAlert(risk.message, "error");
        return;
      }

      if (settings.communicationMode === "auto") {
        await this.runAutoPollCycle(token);
      } else {
        await this.runNewOnlyCycle(token);
      }
    },

    /**
     * 模式一：仅新消息（new-only）
     * 业务定位：不翻页乱扫老列表；
     * 1) 专注捕捉我方刚发第 1 条打招呼冒到顶部的新会话 -> 自动接续发送模板话语（每会话严格仅发 1 次并打标）；
     * 2) 监听我方主动发起过的会话的新回复（未读红点或预览变更）-> 对方要简历则自动发简历，对方拒绝则永久静默；
     * 3) 遇到 HR 主动给我打招呼的陌生会话 -> 识别并标记跳过，绝不被动发送模板话语！
     */
    async runNewOnlyCycle(token) {
      const speedProfile = this.getChatSpeedProfile();
      state.chatStats.currentAction = "监听新发起与回复";
      UI.updateStatusBar();

      const items = this.getChatListItems();
      if (items.length === 0) {
        await this.cancellableDelay(speedProfile.newOnlyScanMs, token);
        return;
      }

      // 实时刷新左侧可见会话的彩色标记徽章，用户一眼可知哪些已发模板/已拒绝/跳过
      this.decorateChatListItems(items);

      const isFirstScan = !this._initialActiveChecked;
      if (isFirstScan) {
        this._initialActiveChecked = true;
        const activeItem = items.find((i) => i.isActive);
        if (activeItem) {
          let activeRes = null;
          await this.withConversationLock(async () => {
            if (!state.isRunning || this.runToken !== token) return;
            activeRes = await HRInteractionManager.processConversation({
              uid: activeItem.uid,
              hrName: activeItem.hrName,
              company: activeItem.company,
              jobTitle: activeItem.jobTitle,
              previewSig: activeItem.previewSig,
              ...this.consumePendingJobContext(activeItem.company, activeItem.jobTitle),
            });
          });
          this._syncPostActionPreview(activeItem, activeRes);
          await this.setupMessageObserver(activeItem, token);
        }
      }

      // 扩大顶部监听窗口至前 30 条（兼容电脑+手机双端并发海投峰值）
      // 关键区分：首次启动仅顺带核验顶部前 5 条未打标会话（绝不扫下面陈年老会话），启动后所有新冒出的会话均立刻优先响应
      const topWindow = items.slice(0, CONFIG.CHAT.NEW_ONLY_TOP_WINDOW || 30);
      const initialUncheckedLimit = 5;
      const candidates = [];

      topWindow.forEach((item, idx) => {
        const existing = ChatSessionManager.findSession(item);
        const prevPreview = this._seenListPreviews.get(item.key);
        const isNewlyAppeared = !isFirstScan && prevPreview === undefined;
        const previewChanged =
          prevPreview !== undefined &&
          item.previewSig &&
          item.previewSig !== prevPreview;

        // 更新内存预览基线
        this._seenListPreviews.set(item.key, item.previewSig);

        // 已拒绝会话：静默跳过，绝不发送新消息
        if (existing && existing.rejected && settings.autoSkipRejected) {
          return;
        }

        // 已标记为 HR 主动打招呼（非我方先发起）：零点击静默跳过
        if (
          existing &&
          existing.initiator === "hr" &&
          !existing.introSent &&
          settings.onlyFollowUpUserInitiated
        ) {
          return;
        }

        // 优先级 1：我刚在电脑或手机端打完招呼，新冒出来的顶部会话（即便无未读红点！）-> 立刻抢占补发模板话语
        if (isNewlyAppeared && (!existing || !existing.introSent)) {
          candidates.push({ item, priority: 1, trigger: "我方新打招呼" });
          return;
        }

        // 优先级 2：收到未读红点新回复（例如 HR 回复“发份简历”或“不太合适”）
        if (item.unreadCount > 0) {
          candidates.push({ item, priority: 2, trigger: "新回复未读" });
          return;
        }

        // 优先级 3：列表预览文本发生变化（过滤掉我方刚发完模板引起的自身预览变动，杜绝已打标会话回马枪！）
        if (previewChanged) {
          const skipSelfEcho =
            existing && existing.introSent && this._isOwnSentPreview(item.previewSig);
          if (!skipSelfEcho) {
            candidates.push({ item, priority: 3, trigger: "消息变动" });
            return;
          }
        }

        // 已打标「已发模板」且无未读红点/无对方新消息：彻底跳过，绝不再轮询
        if (existing && existing.introSent) {
          return;
        }

        // 优先级 4：顶部最新待核验会话（首轮仅看最顶部 5 条，避免把下面几十个陈年旧会话逐个点一遍），或手机端延迟同步空会话复检
        const canRetryEmpty =
          existing &&
          !existing.introSent &&
          existing.initiator === "unknown" &&
          (Number(existing.emptyRetryCount) || 0) > 0 &&
          (Number(existing.emptyRetryCount) || 0) <=
            (CONFIG.CHAT.EMPTY_CHAT_RETRY_MAX || 2) &&
          Date.now() - (existing.lastCheckedAt || 0) >=
            (CONFIG.CHAT.EMPTY_CHAT_RETRY_COOLDOWN_MS || 2500);

        const withinInitialWindow = !isFirstScan || idx < initialUncheckedLimit;
        if (
          settings.autoSendIntro &&
          (canRetryEmpty ||
            (withinInitialWindow && (!existing || (!existing.introSent && !existing.lastCheckedAt))))
        ) {
          candidates.push({
            item,
            priority: 4,
            trigger: canRetryEmpty ? "复检新同步会话" : "顶部待核验新会话",
          });
        }
      });

      // 把首次扫描时剩余列表项也写入基线，防止后续误当成新冒出
      if (isFirstScan) {
        for (const it of items) {
          if (!this._seenListPreviews.has(it.key)) {
            this._seenListPreviews.set(it.key, it.previewSig);
          }
        }
      }

      candidates.sort((a, b) => a.priority - b.priority);

      const sentActions = new Set([
        "sent_intro",
        "intro_incomplete",
        "sent_resume_on_request",
        "ai_replied",
        "agreed_contact_card",
      ]);

      let preemptedByTop = false;
      for (let ci = 0; ci < candidates.length; ci++) {
        const { item, priority, trigger } = candidates[ci];
        if (!state.isRunning || this.runToken !== token) return;

        // 实时抢占：准备处理较低优先级会话前，先看顶部是否刚刚冒出更新的消息/未读红点，有则立刻优先去顶部！
        if (ci > 0 && priority > 1 && this._hasTopPriorityInterrupt(item.key)) {
          preemptedByTop = true;
          this.log("检测到顶部出现最新消息，优先抢占处理最新会话");
          break;
        }

        state.chatStats.currentAction = `${trigger}: ${item.hrName}`;
        UI.updateStatusBar();

        let processedItem = false;
        let lastRes = null;
        await this.withConversationLock(async () => {
          if (!state.isRunning || this.runToken !== token) return;
          const ok = await this.switchToChatItem(item, token);
          if (!ok) return;
          processedItem = true;
          lastRes = await HRInteractionManager.processConversation({
            uid: item.uid,
            hrName: item.hrName,
            company: item.company,
            jobTitle: item.jobTitle,
            previewSig: item.previewSig,
            ...this.consumePendingJobContext(item.company, item.jobTitle),
          });
          this._syncPostActionPreview(item, lastRes);
          await this.setupMessageObserver(item, token);
        });

        if (!processedItem) continue;
        if (!state.isRunning || this.runToken !== token) return;

        // 发完当前会话后如顶部已有更新的新消息，立刻结束本批直接冲去顶部
        if (ci < candidates.length - 1 && this._hasTopPriorityInterrupt(item.key)) {
          preemptedByTop = true;
          this.log("顶部有最新消息到达，立即优先处理");
          break;
        }

        const baseWait = sentActions.has(lastRes?.action)
          ? speedProfile.afterActionMs
          : speedProfile.afterSkipMs;
        await this.cancellableDelay(
          settings.randomDelayEnabled && sentActions.has(lastRes?.action)
            ? Math.round(baseWait * (0.8 + Math.random() * 0.45))
            : baseWait,
          token
        );
      }

      // 确保当前激活窗口始终有实时监听
      const currentActive =
        candidates.length > 0
          ? this.getChatListItems().find((i) => i.isActive)
          : items.find((i) => i.isActive);
      if (
        currentActive &&
        (!this.messageObserver || this.currentMonitoredHR !== currentActive.key)
      ) {
        await this.setupMessageObserver(currentActive, token);
      }

      if (preemptedByTop) {
        return;
      }

      state.chatStats.currentAction = "监听新发起与回复中";
      UI.updateStatusBar();

      await this.cancellableDelay(speedProfile.newOnlyScanMs, token);
    },

    /**
     * 模式二：自动轮询（auto）
     * - 每轮先处理未读红点，再自上而下顺序翻页巡检联系人列表
     * - 零无效点击预过滤：已拒绝直接跳过；已发自我介绍且预览无变化直接跳过
     * - 支持平滑翻页、最大深度上限、随时中断与轮间安静休眠
     */
    async runAutoPollCycle(token) {
      state.chatStats.pollRound = (state.chatStats.pollRound || 0) + 1;
      const round = state.chatStats.pollRound;
      const maxDepth = Math.max(
        5,
        Number(settings.chatPollMaxDepth) || CONFIG.CHAT.MAX_POLL_ITEMS
      );

      state.chatStats.currentAction = `第${round}轮轮询`;
      UI.updateStatusBar();

      const scrollBox = this.getUserListScrollContainer();
      if (scrollBox && scrollBox.scrollTop > 0) {
        try {
          scrollBox.scrollTo({ top: 0, behavior: "smooth" });
        } catch (_) {
          scrollBox.scrollTop = 0;
        }
        await this.cancellableDelay(550, token);
      }

      const roundVisited = new Set();
      let inspectedCount = 0;
      let roundIntro = 0;
      let roundResume = 0;
      let roundRejected = 0;
      let roundHrInitiated = 0;
      let roundSkippedIdle = 0;
      let stagnantScrolls = 0;

      while (state.isRunning && this.runToken === token) {
        const risk = this.detectRiskOrLimitModal();
        if (risk.hit) {
          this._stopWithAlert(risk.message, "error");
          return;
        }

        const visibleItems = this.getChatListItems();
        if (visibleItems.length === 0) {
          this.log("暂未检测到左侧联系人列表，稍后重试", "warn");
          break;
        }
        this.decorateChatListItems(visibleItems);

        // 未读红点会话优先排到当前视口最前面处理
        const orderedItems = [
          ...visibleItems.filter((i) => i.unreadCount > 0),
          ...visibleItems.filter((i) => i.unreadCount === 0),
        ];

        const maxTotalScan = maxDepth * 4;
        let preemptedToTop = false;
        for (const item of orderedItems) {
          if (!state.isRunning || this.runToken !== token) return;
          if (inspectedCount >= maxDepth || roundVisited.size >= maxTotalScan) break;
          if (roundVisited.has(item.key)) continue;

          roundVisited.add(item.key);
          this._seenListPreviews.set(item.key, item.previewSig);

          const decision = this._shouldInspectInPoll(item);
          if (!decision.inspect) {
            if (decision.reason === "rejected") {
              roundRejected++;
            } else if (decision.reason === "hr_initiated") {
              roundHrInitiated++;
            } else {
              roundSkippedIdle++;
            }
            continue;
          }

          state.chatStats.currentAction = `轮询(${inspectedCount + 1}/${maxDepth}): ${item.hrName}`;
          UI.updateStatusBar();

          let res = null;
          let switched = false;
          await this.withConversationLock(async () => {
            if (!state.isRunning || this.runToken !== token) return;
            switched = await this.switchToChatItem(item, token);
            if (!switched) return;
            inspectedCount++;
            res = await HRInteractionManager.processConversation({
              uid: item.uid,
              hrName: item.hrName,
              company: item.company,
              jobTitle: item.jobTitle,
              previewSig: item.previewSig,
              ...this.consumePendingJobContext(item.company, item.jobTitle),
            });
            this._syncPostActionPreview(item, res);
            await this.setupMessageObserver(item, token);
          });

          if (!switched) continue;

          if (res?.action === "sent_intro") roundIntro++;
          else if (res?.action === "sent_resume_on_request") roundResume++;
          else if (res?.action === "marked_rejected" || res?.action === "skipped_rejected") {
            roundRejected++;
          } else if (res?.action === "skipped_hr_initiated") {
            roundHrInitiated++;
          }

          // 若当前已向下翻页，而列表顶部刚冒出新未读/新打招呼，立刻中断往下扫并回顶部优先处理！
          if (
            scrollBox &&
            scrollBox.scrollTop > 10 &&
            this._hasTopPriorityInterrupt(item.key)
          ) {
            preemptedToTop = true;
            this.log("检测到顶部出现最新消息，中断翻页立刻回到顶部优先处理");
            break;
          }

          if (!state.isRunning || this.runToken !== token) return;
          const pollSpeed = this.getChatSpeedProfile();
          const didSend =
            res?.action === "sent_intro" ||
            res?.action === "intro_incomplete" ||
            res?.action === "sent_resume_on_request" ||
            res?.action === "ai_replied" ||
            res?.action === "agreed_contact_card";
          const pollWait = didSend ? pollSpeed.afterActionMs : pollSpeed.afterSkipMs;
          await this.cancellableDelay(
            settings.randomDelayEnabled && didSend
              ? Math.round(pollWait * (0.8 + Math.random() * 0.45))
              : pollWait,
            token
          );
        }

        if (preemptedToTop) {
          if (scrollBox && scrollBox.scrollTop > 0) {
            try {
              scrollBox.scrollTo({ top: 0, behavior: "auto" });
            } catch (_) {
              scrollBox.scrollTop = 0;
            }
          }
          return;
        }

        if (inspectedCount >= maxDepth || roundVisited.size >= maxTotalScan) {
          break;
        }

        // 平滑向下翻页加载更多联系人
        if (!scrollBox) break;
        const maxScrollTop = scrollBox.scrollHeight - scrollBox.clientHeight;
        if (maxScrollTop <= 4 || scrollBox.scrollTop >= maxScrollTop - 8) {
          break;
        }

        const beforeTop = scrollBox.scrollTop;
        const stepPx = Math.max(220, Math.round(scrollBox.clientHeight * 0.72));
        const nextTop = Math.min(maxScrollTop, beforeTop + stepPx);
        try {
          scrollBox.scrollTo({ top: nextTop, behavior: "smooth" });
        } catch (_) {
          scrollBox.scrollTop = nextTop;
        }

        const alive = await this.cancellableDelay(
          this.getChatSpeedProfile().pollScrollWaitMs,
          token
        );
        if (!alive) return;

        if (Math.abs(scrollBox.scrollTop - beforeTop) < 4) {
          stagnantScrolls++;
          if (stagnantScrolls >= 2) break;
        } else {
          stagnantScrolls = 0;
        }
      }

      if (!state.isRunning || this.runToken !== token) return;

      this.log(
        `第 ${round} 轮自动轮询完成：扫描 ${roundVisited.size} 人，切入 ${inspectedCount} 人（发模板 ${roundIntro} / 发简历 ${roundResume} / 跳过拒绝 ${roundRejected} / 跳过HR主动 ${roundHrInitiated} / 无变化 ${roundSkippedIdle}）`,
        roundIntro > 0 || roundResume > 0 ? "success" : "info"
      );

      // 轮询结束平滑回到顶部，并确保当前激活窗口已挂载实时监听（修复 P1-1 休眠期空窗）
      if (scrollBox && scrollBox.scrollTop > 0) {
        try {
          scrollBox.scrollTo({ top: 0, behavior: "smooth" });
        } catch (_) {
          scrollBox.scrollTop = 0;
        }
      }
      const activeAfterPoll = this.getChatListItems().find((i) => i.isActive);
      if (activeAfterPoll && (!this.messageObserver || this.currentMonitoredHR !== activeAfterPoll.key)) {
        await this.setupMessageObserver(activeAfterPoll, token);
      }

      state.chatStats.currentAction = `第${round}轮休眠待命`;
      UI.updateStatusBar();

      const basePause = this.getChatSpeedProfile().pollRoundPauseMs;
      const pauseMs = settings.randomDelayEnabled
        ? Math.round(basePause * (0.8 + Math.random() * 0.45))
        : basePause;
      await this.cancellableDelay(pauseMs, token, { wakeOnUnread: true });
    },

    resetMessageState() {
      this.lastProcessedMessage = null;
      this.processingMessage = false;
      this._pendingReprocess = false;
    },

    /**
     * 对当前激活的聊天窗口挂载防抖 MutationObserver（监听新到达的对方消息或系统拒绝提示，绑定 runToken 防串话）
     */
    async setupMessageObserver(itemContext = {}, boundToken = this.runToken) {
      const chatContainer = HRInteractionManager.getChatListContainer();
      if (!chatContainer) return;

      const hrKey =
        typeof itemContext === "string"
          ? itemContext
          : itemContext.key || `${itemContext.hrName || ""}-${itemContext.company || ""}`;

      if (
        this.currentMonitoredHR === hrKey &&
        this.messageObserver &&
        this._observedContainer === chatContainer
      ) {
        return;
      }

      this.clearMessageObserver();
      this.currentMonitoredHR = hrKey;
      this._observedContainer = chatContainer;

      const scheduleReprocess = () => {
        if (!state.isRunning || this.runToken !== boundToken) return;
        if (this.processingMessage || this._conversationBusy) {
          this._pendingReprocess = true;
          return;
        }
        if (this._messageDebounceTimer) {
          clearTimeout(this._messageDebounceTimer);
        }
        this._messageDebounceTimer = setTimeout(() => {
          this._messageDebounceTimer = null;
          this.handleNewMessage(itemContext, boundToken);
        }, CONFIG.CHAT.MESSAGE_DEBOUNCE_MS || 650);
      };

      this.messageObserver = new MutationObserver((mutations) => {
        if (!state.isRunning || this.runToken !== boundToken) return;

        let hasRelevantAddition = false;
        for (const mutation of mutations) {
          if (mutation.type === "childList" && mutation.addedNodes.length > 0) {
            for (const node of mutation.addedNodes) {
              if (!node || node.nodeType !== 1) continue;
              const cls = String(node.className || "");
              if (
                cls.includes("item-friend") ||
                cls.includes("item-system") ||
                cls.includes("msg-system") ||
                node.querySelector?.(".item-friend, .message-card-wrap, .msg-system")
              ) {
                hasRelevantAddition = true;
                break;
              }
            }
          }
          if (hasRelevantAddition) break;
        }

        if (hasRelevantAddition) {
          scheduleReprocess();
        }
      });

      this.messageObserver.observe(chatContainer, {
        childList: true,
        subtree: true,
      });
    },

    /**
     * 当前打开的聊天框收到对方新消息或系统提示时的防抖串行处理（受全局会话锁保护，无并发重发）
     */
    async handleNewMessage(itemContext = {}, expectedToken = this.runToken) {
      if (!state.isRunning || this.runToken !== expectedToken) return;
      if (this.processingMessage || this._conversationBusy) {
        this._pendingReprocess = true;
        return;
      }

      this.processingMessage = true;
      this._pendingReprocess = false;

      try {
        await this.withConversationLock(async () => {
          if (!state.isRunning || this.runToken !== expectedToken) return;

          const ctx =
            typeof itemContext === "string"
              ? {
                  hrName: itemContext.split("-")[0],
                  company: itemContext.split("-").slice(1).join("-"),
                }
              : itemContext;

          // 二次校验：当前右侧窗口必须仍是该监听会话，防止切人期间残留回调串话
          const expectedKey =
            typeof itemContext === "string"
              ? itemContext
              : itemContext.key || `${ctx.hrName || ""}-${ctx.company || ""}`;
          if (this.currentMonitoredHR && expectedKey && this.currentMonitoredHR !== expectedKey) {
            return;
          }

          const liveHeader = this.getRightPaneHeaderInfo();
          const liveName = (liveHeader.hrName || "").toLowerCase();
          const liveRaw = (liveHeader.rawHeaderText || "").toLowerCase();
          const expectedName = (ctx.hrName || "").toLowerCase();
          if (
            expectedName &&
            expectedName !== "未知" &&
            liveName &&
            !liveName.includes(expectedName) &&
            !expectedName.includes(liveName) &&
            !(liveRaw && liveRaw.includes(expectedName))
          ) {
            return;
          }

          const snap = HRInteractionManager.collectConversationSnapshot(ctx);
          if (!snap.lastFriendSig || snap.lastFriendSig === this.lastProcessedMessage) {
            return;
          }
          this.lastProcessedMessage = snap.lastFriendSig;

          const latestPreview =
            snap.recentFriendMessages[snap.recentFriendMessages.length - 1] ||
            (snap.cards.length > 0 ? `[卡片] ${snap.cards[snap.cards.length - 1].text}` : "");
          if (latestPreview) {
            this.log(`收到实时新消息（${snap.hrName || "对方"}）：${latestPreview.slice(0, 50)}`);
          }

          await HRInteractionManager.processConversation(ctx);
        });
      } catch (error) {
        this.log(`处理实时新消息出错: ${error.message}`, "error");
      } finally {
        this.processingMessage = false;
        if (this._pendingReprocess && state.isRunning && this.runToken === expectedToken) {
          this._pendingReprocess = false;
          if (this._reprocessTimer) clearTimeout(this._reprocessTimer);
          this._reprocessTimer = setTimeout(() => {
            this._reprocessTimer = null;
            this.handleNewMessage(itemContext, expectedToken);
          }, 350);
        }
      }
    },

    cleanMessage(message) {
      return ChatIntentAnalyzer.normalizeText(message);
    },

    getLatestChatLi() {
      const items = this.getChatListItems();
      return items.length > 0 ? items[0].element : null;
    },

    /** 从链接或属性提取 BOSS 职位唯一 ID（用于区分同一 HR 重开的同名新职位） */
    _extractJobIdFromHref(href) {
      const s = String(href || "");
      const m = s.match(/\/job_detail\/([^./?#]+)/i);
      if (m && m[1]) return m[1].trim();
      const q = s.match(/[?&](?:jobId|encryptJobId|jid)=([^&#]+)/i);
      if (q && q[1]) return decodeURIComponent(q[1]).trim();
      return "";
    },

    /** 提取单个职位卡片上的职位名、公司名、可选 HR 姓名与平台唯一 jobId */
    getCardJobMeta(card) {
      if (!card || typeof card.querySelector !== "function") {
        return { title: "", company: "", hrName: "", jobId: "" };
      }
      const title = (card.querySelector(".job-name")?.textContent || "").trim();
      const company = (
        card.querySelector(".company-name")?.textContent ||
        card.querySelector("[class*='company-name']")?.textContent ||
        card.querySelector(".company-info a")?.textContent ||
        ""
      ).trim();
      const rawHr = (
        card.querySelector(".boss-name")?.textContent ||
        card.querySelector(".info-public")?.textContent ||
        card.querySelector(".boss-info")?.textContent ||
        ""
      ).trim();
      const hrName = DeliveredRecordManager._cleanHrDisplayName(rawHr);
      const jobLink =
        card.querySelector('a[href*="/job_detail/"]') ||
        card.querySelector("a.job-name");
      const jobId = (
        card.getAttribute("data-jid") ||
        card.getAttribute("data-jobid") ||
        card.getAttribute("data-encrypt-jobid") ||
        card.dataset?.jid ||
        this._extractJobIdFromHref(jobLink?.getAttribute("href")) ||
        ""
      ).trim();
      return { title, company, hrName, jobId };
    },

    /** 从右侧详情面板或 URL 提取当前职位唯一 jobId */
    getDetailJobId() {
      const detailLink =
        document.querySelector('.job-detail-box a[href*="/job_detail/"]') ||
        document.querySelector('.job-detail-header a[href*="/job_detail/"]') ||
        document.querySelector('.job-detail-container a[href*="/job_detail/"]');
      const fromLink = this._extractJobIdFromHref(detailLink?.getAttribute("href"));
      if (fromLink) return fromLink;
      const fromUrl = this._extractJobIdFromHref(window.location?.href || "");
      return fromUrl || "";
    },

    /**
     * 精准提取右侧当前职位详情面板的纯净 HR 姓名（自动剥离在线/活跃标签子元素文本）
     */
    getDetailHrName() {
      const extractPureName = (el) => {
        if (!el) return "";
        // 优先仅取直属文本节点，彻底避开内嵌的 .boss-online-tag / .boss-active-time
        if (el.childNodes && el.childNodes.length > 0) {
          const directText = Array.from(el.childNodes)
            .filter((n) => n && n.nodeType === 3)
            .map((n) => n.textContent || "")
            .join(" ")
            .trim();
          const cleanedDirect = DeliveredRecordManager._cleanHrDisplayName(directText);
          if (cleanedDirect) return cleanedDirect;
        }
        return DeliveredRecordManager._cleanHrDisplayName(el.textContent || "");
      };

      const selectors = [
        ".job-detail-box .job-boss-info .name",
        ".job-detail-container .job-boss-info .name",
        ".job-boss-info .name",
      ];
      for (const sel of selectors) {
        const el = document.querySelector(sel);
        const name = extractPureName(el);
        if (name) return name;
      }
      const attrEl = document.querySelector(".boss-info-attr");
      if (attrEl && attrEl.previousElementSibling) {
        const name = extractPureName(attrEl.previousElementSibling);
        if (name) return name;
      }
      return "";
    },

    getPositionName() {
      try {
        // 列表页优先读取右侧详情容器内的职位标题，避免误抓左侧第一张卡片的 .job-name
        const detailSelectors = [
          ".job-detail-box .job-name",
          ".job-detail-header .job-name",
          ".job-detail-header .name",
          ".job-detail-container .job-name",
        ];
        for (const sel of detailSelectors) {
          const el = document.querySelector(sel);
          const txt = el?.textContent?.trim();
          if (txt) return txt;
        }

        const positionNameElement =
          Core.getCachedElement(".position-name", true) ||
          Core.getCachedElement(
            '[class*="position-content"] .left-content .position-name',
            true
          ) ||
          document.querySelector(".position-name") ||
          Core.getCachedElement(".job-name", true) ||
          document.querySelector(".job-name");

        if (positionNameElement) {
          return positionNameElement.textContent.trim();
        } else {
          // Silent failure is better here as we might check multiple times
          return "";
        }
      } catch (e) {
        Core.log(`获取岗位名称出错: ${e.message}`);
        return "";
      }
    },

    /**
     * 读取当前职位详情面板的职位描述（JD）正文，读不到返回空串
     * 多候选选择器 + 取文本最长的一段（详情面板可能有多个同名区块），截断到 800 字控制 AI token
     */
    getJobDescription() {
      try {
        const selectors = [
          ".job-sec-text",
          ".job-detail-section .job-sec-text",
          '[class*="job-sec-text"]',
        ];
        let best = "";
        for (const sel of selectors) {
          for (const el of document.querySelectorAll(sel)) {
            const text = el?.textContent?.trim() || "";
            if (text.length > best.length) best = text;
          }
          if (best) break;
        }
        return best.slice(0, 800);
      } catch (e) {
        Core.log(`获取职位描述出错: ${e.message}`);
        return "";
      }
    },

    /**
     * 读取并消费列表页暂存的职位上下文队列（支持公司 + 职位精准匹配，防止海投串 JD）
     */
    consumePendingJobContext(chatCompany, chatJobTitle = "") {
      const storageKey = CONFIG.STORAGE_KEYS.PENDING_JOB_CONTEXT;
      try {
        const raw = localStorage.getItem(storageKey);
        if (!raw) return {};

        const parsed = JSON.parse(raw);
        let queue = Array.isArray(parsed)
          ? parsed
          : parsed && typeof parsed === "object"
            ? [parsed]
            : [];

        const now = Date.now();
        queue = queue.filter(
          (ctx) =>
            ctx &&
            typeof ctx === "object" &&
            ctx.jd &&
            String(ctx.jd).trim() &&
            now - (ctx.ts || 0) <= CONFIG.PENDING_JOB_CONTEXT_TTL_MS
        );

        if (queue.length === 0) {
          localStorage.removeItem(storageKey);
          return {};
        }

        const normalize = (s) =>
          String(s || "")
            .trim()
            .toLowerCase()
            .replace(/[·•\s]+/g, "");
        const currentCompany = normalize(chatCompany);
        const currentTitle = normalize(chatJobTitle);
        if (!currentCompany) {
          localStorage.setItem(storageKey, JSON.stringify(queue));
          return {};
        }

        const isCompanyMatch = (c) => {
          const p = normalize(c);
          return (
            Boolean(p) &&
            (p === currentCompany ||
              p.includes(currentCompany) ||
              currentCompany.includes(p))
          );
        };

        // 优先同时匹配公司+职位名，其次匹配同公司最新一条
        let hitIdx = -1;
        if (currentTitle) {
          for (let i = queue.length - 1; i >= 0; i--) {
            const pTitle = normalize(queue[i].title);
            if (
              isCompanyMatch(queue[i].company) &&
              pTitle &&
              (pTitle === currentTitle ||
                pTitle.includes(currentTitle) ||
                currentTitle.includes(pTitle))
            ) {
              hitIdx = i;
              break;
            }
          }
        }
        if (hitIdx < 0) {
          for (let i = queue.length - 1; i >= 0; i--) {
            if (isCompanyMatch(queue[i].company)) {
              hitIdx = i;
              break;
            }
          }
        }

        if (hitIdx < 0) {
          localStorage.setItem(storageKey, JSON.stringify(queue));
          return {};
        }

        const [ctx] = queue.splice(hitIdx, 1);
        if (queue.length > 0) {
          localStorage.setItem(storageKey, JSON.stringify(queue));
        } else {
          localStorage.removeItem(storageKey);
        }

        this.log(
          `已匹配职位上下文：${ctx.title || "未知职位"} @ ${ctx.company || "未知公司"}`
        );
        return {
          jobTitle: String(ctx.title || "").trim(),
          company: String(ctx.company || "").trim(),
          salary: String(ctx.salary || "").trim(),
          jd: String(ctx.jd).trim(),
        };
      } catch (e) {
        this.log(`读取职位上下文出错: ${e.message}`);
        return {};
      }
    },

    /**
     * 读取列表卡片内的薪资元素与文本（覆盖 BOSS 多版本卡片类名，便于字体解码器读取 fontFamily / Vue 数据）
     */
    getCardSalaryInfo(card) {
      if (!card) return { text: "", element: null };
      const selectors = [
        ".job-salary",
        ".salary",
        ".salary-text",
        ".job-info .salary",
        ".job-title .salary",
        '[class*="salary"]',
      ];
      for (const sel of selectors) {
        const el = card.querySelector(sel);
        if (el) {
          const text = (el.textContent || "").trim();
          if (text) return { text, element: el };
        }
      }
      return { text: "", element: null };
    },

    /**
     * 精确读取右侧当前职位详情面板的薪资元素与文本（严禁先查全局 .salary 误抓左侧首张卡片）
     */
    getDetailSalaryInfo() {
      try {
        const scopedSelectors = [
          ".job-detail-box .salary",
          ".job-detail-box .job-salary",
          ".job-detail-header .salary",
          ".job-detail-header .job-salary",
          ".job-detail-info .salary",
          ".job-detail .salary",
          ".job-detail .job-salary",
          ".job-banner .salary",
          ".info-primary .salary",
          ".job-primary .salary",
          ".chat-conversation .salary",
          ".chat-position-content .salary",
          '[class*="position-content"] .salary',
          ".info-public .salary",
          ".salary-desc",
          ".salary-range",
        ];
        for (const sel of scopedSelectors) {
          const el = document.querySelector(sel);
          if (el && el.isConnected && !el.closest("li.job-card-box")) {
            const text = (el.textContent || "").trim();
            if (text) return { text, element: el };
          }
        }
        // 兜底：遍历页面所有薪资节点，排除左侧卡片列表里的节点
        const fallbackNodes = document.querySelectorAll(".salary, .job-salary");
        for (const el of fallbackNodes) {
          if (el && el.isConnected && !el.closest("li.job-card-box")) {
            const text = (el.textContent || "").trim();
            if (text) return { text, element: el };
          }
        }
        return { text: "", element: null };
      } catch (e) {
        Core.log(`获取详情薪资出错: ${e.message}`);
        return { text: "", element: null };
      }
    },

    /**
     * 读取当前职位详情页的薪资文本（自动尝试解码 BOSS 加密字体）
     */
    getSalary() {
      const info = this.getDetailSalaryInfo();
      if (!info.text) return "";
      const dec = SalaryFontDecoder.decode(info.text, info.element);
      return dec.text || info.text;
    },

    /**
     * 读取当前职位的工作地点（多候选选择器回退，读不到返回空串）
     */
    getJobLocation() {
      try {
        const selectors = [
          ".job-area",
          ".job-address-desc",
          ".job-location",
          ".company-location",
          ".area-view",
          '[class*="position-content"] .job-area',
        ];
        for (const sel of selectors) {
          const el =
            Core.getCachedElement(sel, true) || document.querySelector(sel);
          if (el) {
            const text = el.textContent.trim();
            if (text) return text;
          }
        }
        return "";
      } catch (e) {
        Core.log(`获取工作地点出错: ${e.message}`);
        return "";
      }
    },

    async aiReply(overrideMessage = "") {
      if (!state.isRunning) return false;
      try {
        if (!state.settings.autoReply) {
          return false;
        }

        const lastMessage =
          overrideMessage || (await this.getLastFriendMessageText());
        if (!lastMessage) return false;

        // 兜底：拒绝消息绝不触发 AI 回复
        if (
          state.settings.autoSkipRejected &&
          ChatIntentAnalyzer.analyzeRejection({ friendMessages: [lastMessage] }).rejected
        ) {
          return false;
        }

        const today = getLocalDateStr();
        if (state.ai.lastAiDate !== today) {
          state.ai.replyCount = 0;
          state.ai.lastAiDate = today;
          StatePersistence.saveState();
        }

        const maxReplies = 10;
        if (state.ai.replyCount >= maxReplies) {
          this.log(`今日 AI 回复已达上限（${maxReplies} 条）`, "warn");
          return false;
        }

        const aiReplyText = await this.requestAi(lastMessage);
        if (!aiReplyText) return false;

        const sent = await HRInteractionManager.sendCustomReply(aiReplyText);
        if (!sent) return false;

        this.log(`AI回复: ${aiReplyText.slice(0, 30)}...`, "success");
        state.ai.replyCount++;
        StatePersistence.saveState();
        return true;
      } catch (error) {
        ErrorHandler.handle(error, "Core.aiReply");
        this.log(`AI回复出错: ${error.message}`, "warn");
        return false;
      }
    },

    /**
     * 调用讯飞星火对话接口
     * @param {string} message - 用户消息
     * @param {string} [systemPrompt] - 可选自定义 system prompt（如打招呼语微调），不传时使用 AI 角色配置
     * @returns {Promise<string>} 模型回复文本
     */
    async requestAi(message, systemPrompt = null) {
      // 如需使用讯飞星火 AI 功能，请在控制台执行 localStorage.setItem("sparkAuthToken", "你的API_PASSWORD")
      const authToken = (localStorage.getItem("sparkAuthToken") || "").trim();
      if (!authToken) {
        return Promise.reject(
          new Error("未配置 sparkAuthToken，已跳过 AI 请求")
        );
      }

      const apiUrl = "https://spark-api-open.xf-yun.com/v1/chat/completions";

      const requestBody = {
        model: "lite",
        messages: [
          {
            role: "system",
            content:
              systemPrompt ||
              localStorage.getItem("aiRole") ||
              "你是有经验的求职者，你会用口语化的表达（如“行”、“呃”）和语气词（如“啊”、“吗”）使对话自然。你回复对方很肯定且言简意赅，不会发送段落和长句子。",
          },
          { role: "user", content: message },
        ],
        temperature: 0.9,
        top_p: 0.8,
        max_tokens: 512,
      };

      return new Promise((resolve, reject) => {
        GM_xmlhttpRequest({
          method: "POST",
          url: apiUrl,
          headers: {
            "Content-Type": "application/json",
            Authorization: "Bearer " + authToken,
          },
          data: JSON.stringify(requestBody),
          timeout: 20000,
          onload: (response) => {
            try {
              const result = JSON.parse(response.responseText);
              if (result.code !== 0)
                throw new Error(
                  "API错误: " + result.message + "（Code: " + result.code + "）"
                );
              resolve(result.choices[0].message.content.trim());
            } catch (error) {
              reject(
                new Error(
                  "响应解析失败: " +
                  error.message +
                  "\n原始响应: " +
                  response.responseText
                )
              );
            }
          },
          onerror: (error) => reject(new Error("网络请求失败: " + error)),
          ontimeout: () => reject(new Error("AI请求超时")),
        });
      });
    },

    async getLastFriendMessageText() {
      try {
        const chatContainer = HRInteractionManager.getChatListContainer();
        if (!chatContainer) return null;

        const friendMessages = Array.from(
          chatContainer.querySelectorAll("li.message-item.item-friend")
        );
        if (friendMessages.length === 0) return null;

        const lastMessageEl = friendMessages[friendMessages.length - 1];
        const textEl = lastMessageEl.querySelector(".text span, .text");
        return textEl?.textContent?.trim() || null;
      } catch (error) {
        ErrorHandler.handle(error, "Core.getLastFriendMessageText");
        this.log(`获取消息出错: ${error.message}`);
        return null;
      }
    },

    async simulateClick(element) {
      if (!element) return;

      const rect = element.getBoundingClientRect();
      const x = rect.left + rect.width / 2;
      const y = rect.top + rect.height / 2;

      const dispatchMouseEvent = (type, options = {}) => {
        const event = new MouseEvent(type, {
          bubbles: true,
          cancelable: true,
          view: document.defaultView,
          clientX: x,
          clientY: y,
          ...options,
        });
        element.dispatchEvent(event);
      };

      const stepDelay =
        UI.currentPageType === UI.PAGE_TYPES.CHAT || location.pathname.includes("/chat")
          ? this.getChatSpeedProfile().clickStepMs
          : CONFIG.DELAYS.SHORT;

      dispatchMouseEvent("mouseover");
      await this.delay(stepDelay);
      dispatchMouseEvent("mousemove");
      await this.delay(stepDelay);
      dispatchMouseEvent("mousedown", { button: 0 });
      await this.delay(stepDelay);
      dispatchMouseEvent("mouseup", { button: 0 });
      await this.delay(stepDelay);
      dispatchMouseEvent("click", { button: 0 });
    },

    async waitForElement(selectorOrFunction, timeout = 5000) {
      return new Promise((resolve) => {
        let element;
        if (typeof selectorOrFunction === "function")
          element = selectorOrFunction();
        else element = document.querySelector(selectorOrFunction);

        if (element) return resolve(element);

        const timeoutId = setTimeout(() => {
          observer.disconnect();
          resolve(null);
        }, timeout);
        const observer = new MutationObserver(() => {
          if (typeof selectorOrFunction === "function")
            element = selectorOrFunction();
          else element = document.querySelector(selectorOrFunction);
          if (element) {
            clearTimeout(timeoutId);
            observer.disconnect();
            resolve(element);
          }
        });
        observer.observe(document.body, { childList: true, subtree: true });
      });
    },

    getContextMultiplier(context) {
      const multipliers = {
        dict_load: 1.0,
        click: 0.8,
        selection: 0.8,
        default: 1.0,
      };
      return multipliers[context] || multipliers["default"];
    },

    async smartDelay(baseTime, context = "default") {
      const multiplier = this.getContextMultiplier(context);
      const adjustedTime = baseTime * multiplier;
      return this.delay(adjustedTime);
    },

    async delay(ms) {
      return new Promise((resolve) => setTimeout(resolve, ms));
    },

    async handleGreetSettingsPage() {
      try {
        localStorage.setItem(STORAGE.VISITED_GREET_SET, "true");

        await this.delay(1000);

        const titleElement = document.querySelector("h3.title-wrap");

        if (titleElement) {
          titleElement.textContent = "请务必打开 打招呼语功能";
          titleElement.style.color = "red";
          titleElement.style.fontWeight = "bold";
          titleElement.style.fontSize = "18px";
        }

        const possibleSelectors = [
          "h4 .ui-switch",
          ".ui-switch",
          "span.ui-switch",
          "[class*='ui-switch']"
        ];

        let switchElement = null;
        for (const selector of possibleSelectors) {
          switchElement = document.querySelector(selector);
          if (switchElement) {
            break;
          }
        }

        if (switchElement) {
          const isChecked = switchElement.classList.contains("ui-switch-checked");
          if (!isChecked) {
            await this.simulateClick(switchElement);
            await this.delay(800);

            const newSwitchElement = document.querySelector(possibleSelectors.find(s => document.querySelector(s)));
            if (newSwitchElement && newSwitchElement.classList.contains("ui-switch-checked")) {
              UI.notify("招呼语功能已启用", "success");
            } else {
              await this.simulateClick(switchElement);
              await this.delay(500);

              const finalSwitchElement = document.querySelector(possibleSelectors.find(s => document.querySelector(s)));
              if (finalSwitchElement && finalSwitchElement.classList.contains("ui-switch-checked")) {
                UI.notify("招呼语功能已启用", "success");
              } else {
                UI.notify("请手动启用招呼语功能", "warning");
              }
            }
          } else {
            UI.notify("招呼语功能已启用", "success");
          }
        } else {
          const allSwitches = document.querySelectorAll("[class*='switch']");
          allSwitches.forEach((el, index) => {
            this.log(`开关 ${index + 1}: ${el.className}, 文本: ${el.textContent?.trim()}`);
          });
        }
      } catch (error) {
        ErrorHandler.handle(error, 'Core.handleGreetSettingsPage');
      }
    },

    extractTwoCharKeywords(text) {
      const keywords = [];
      const cleanedText = text.replace(/[\s,，.。:：;；""''\[\]\(\)\{\}]/g, "");

      for (let i = 0; i < cleanedText.length - 1; i++) {
        keywords.push(cleanedText.substring(i, i + 2));
      }

      return keywords;
    },

    resetCycle() {
      if (state.isRunning) {
        toggleProcess();
      }
      this.log("本轮岗位沟通已完成！", "success");
      state.currentIndex = 0;
      UI.updateStatusBar();
    },

    log(message, level = "info") {
      const logEntry = `[${new Date().toLocaleTimeString()}] ${message}`;
      const logPanel = document.querySelector("#pro-log");
      if (logPanel) {
        const logItem = document.createElement("div");
        logItem.className =
          "log-item" +
          (level === "warn"
            ? " log-warn"
            : level === "error"
              ? " log-error"
              : level === "success"
                ? " log-success"
                : "");
        logItem.textContent = logEntry;
        logPanel.appendChild(logItem);

        // 控制日志最大条数，避免长时间运行 DOM 堆积
        while (logPanel.children.length > 300) {
          logPanel.removeChild(logPanel.firstChild);
        }
        logPanel.scrollTop = logPanel.scrollHeight;
      }
    },

    async getCurrentCompanyName() {
      try {
        let companyName = "";
        let retries = 0;
        const maxRetries = 10;

        while (retries < maxRetries && !companyName) {
          const bossInfoAttr = document.querySelector(".boss-info-attr");
          if (bossInfoAttr) {
            const text = bossInfoAttr.textContent.trim();
            if (text) {
              const parts = text.split("·");
              if (parts.length >= 1) {
                companyName = parts[0].trim();
                if (companyName) {
                  return companyName;
                }
              }
            }
          }

          retries++;
          if (retries < maxRetries) {
            await this.delay(200);
          }
        }

        return companyName;
      } catch (error) {
        console.log(`获取公司名失败: ${error.message}`);
        return "";
      }
    },

    async fetchCompanyComments(companyName, page = 1, size = 10) {
      return new Promise((resolve, reject) => {
        if (!companyName) {
          resolve({ success: false, data: null, message: "公司名不能为空" });
          return;
        }

        const apiUrl = `https://jasun.xyz/api/public/boss-reviews?company_name=${encodeURIComponent(companyName)}&page=${page}&size=${size}`;

        GM_xmlhttpRequest({
          method: "GET",
          url: apiUrl,
          headers: {
            "Content-Type": "application/json",
          },
          timeout: 10000,
          onload: (response) => {
            try {
              const data = JSON.parse(response.responseText);
              if (data.code === 200) {
                resolve({ success: true, data: data.data, message: data.message });
              } else {
                resolve({ success: false, data: null, message: data.message || "获取评论失败" });
              }
            } catch (error) {
              console.log(`解析评论数据失败: ${error.message}`);
              resolve({ success: false, data: null, message: "响应解析失败" });
            }
          },
          onerror: (error) => {
            console.log(`获取评论失败: ${error.message}`);
            resolve({ success: false, data: null, message: "网络请求失败" });
          },
          ontimeout: () => {
            console.log("获取评论超时");
            resolve({ success: false, data: null, message: "请求超时" });
          },
        });
      });
    },

    async submitCompanyComment(companyName, comment) {
      return new Promise((resolve, reject) => {
        if (!companyName || !comment) {
          resolve({ success: false, message: "公司名和评论不能为空" });
          return;
        }

        const cardKey =
          localStorage.getItem("cardKey") || state.activation.cardKey || "";
        if (!cardKey) {
          resolve({ success: false, message: "第三方评论接口暂不支持未授权提交，仅支持查看" });
          return;
        }

        const apiUrl = `https://jasun.xyz/api/public/boss-reviews`;

        GM_xmlhttpRequest({
          method: "POST",
          url: apiUrl,
          headers: {
            "Content-Type": "application/json",
          },
          data: JSON.stringify({
            card_key: cardKey,
            company_name: companyName,
            content: comment,
          }),
          timeout: 10000,
          onload: (response) => {
            try {
              const data = JSON.parse(response.responseText);
              if (data.code === 200) {
                resolve({ success: true, message: data.message || "评论发布成功" });
              } else {
                resolve({ success: false, message: data.message || "评论提交失败" });
              }
            } catch (error) {
              resolve({ success: false, message: "响应解析失败" });
            }
          },
          onerror: (error) => {
            resolve({ success: false, message: "网络请求失败" });
          },
          ontimeout: () => {
            resolve({ success: false, message: "请求超时" });
          },
        });
      });
    },

    displayComments(comments, companyName) {
      const commentsPanel = document.querySelector("#pro-comments");
      if (!commentsPanel) return;

      commentsPanel.innerHTML = "";
      commentsPanel.style.position = "relative";
      commentsPanel.style.padding = "0";
      commentsPanel.style.display =
        state.ui.activePanelTab === "comments" ? "flex" : "none";
      commentsPanel.style.flexDirection = "column";

      if (!companyName) {
        const noCompanyItem = document.createElement("div");
        noCompanyItem.className = "comment-item";
        noCompanyItem.style.cssText =
          "padding: 20px; color: #64748b; text-align: center; font-size: 12px;";
        noCompanyItem.textContent = "请先在左侧点击选择一个职位卡片，再查看公司评论";
        commentsPanel.appendChild(noCompanyItem);
        return;
      }

      const contentContainer = document.createElement("div");
      contentContainer.className = "comment-content-container";
      contentContainer.style.cssText =
        "flex: 1; overflow-y: auto; padding: 10px;";

      const headerItem = document.createElement("div");
      headerItem.className = "comment-header";
      headerItem.style.cssText =
        "font-size: 12px; font-weight: 600; color: #1e293b; margin-bottom: 8px;";
      headerItem.textContent = `当前公司：${companyName}`;
      contentContainer.appendChild(headerItem);

      if (!comments || comments.length === 0) {
        const noCommentsItem = document.createElement("div");
        noCommentsItem.className = "comment-item";
        noCommentsItem.style.cssText =
          "padding: 12px; color: #64748b; text-align: center; font-size: 12px;";
        noCommentsItem.textContent = "这家公司暂无评论记录";
        contentContainer.appendChild(noCommentsItem);
      } else {
        comments.forEach((comment) => {
          const commentItem = document.createElement("div");
          commentItem.className = "comment-item";
          commentItem.style.cssText =
            "padding: 8px 10px; border: 1px solid #e2e8f0; margin-bottom: 6px; background: #ffffff; border-radius: 8px;";

          const contentDiv = document.createElement("div");
          contentDiv.style.cssText =
            "color: #334155; font-size: 12.5px; line-height: 1.5; margin-bottom: 4px; word-break: break-word;";
          contentDiv.textContent = comment.content || comment.comment || String(comment || "");

          const metaDiv = document.createElement("div");
          metaDiv.style.cssText = "font-size: 11px; color: #94a3b8;";
          metaDiv.textContent =
            comment.createdAt || comment.time || new Date().toLocaleString();

          commentItem.appendChild(contentDiv);
          commentItem.appendChild(metaDiv);
          contentContainer.appendChild(commentItem);
        });
      }

      commentsPanel.appendChild(contentContainer);

      const inputContainer = document.createElement("div");
      inputContainer.className = "comment-input-container";
      inputContainer.style.cssText =
        "flex-shrink: 0; padding: 8px; background: #f1f5f9; border-top: 1px solid #e2e8f0; display: flex; gap: 6px; align-items: center;";

      const input = document.createElement("input");
      input.type = "text";
      input.id = "comment-input";
      input.className = "bh-input";
      input.placeholder = "添加一条公司评价...";
      input.style.height = "28px";
      input.style.fontSize = "12px";

      const submitBtn = document.createElement("button");
      submitBtn.type = "button";
      submitBtn.textContent = "发送";
      submitBtn.style.cssText =
        "padding: 5px 12px; background: var(--primary-color); color: white; border: none; border-radius: 7px; font-size: 12px; font-weight: 500; cursor: pointer; white-space: nowrap;";

      submitBtn.onclick = async () => {
        const commentText = input.value.trim();
        if (!commentText) {
          UI.notify("请输入评论内容", "warning");
          return;
        }

        submitBtn.disabled = true;
        submitBtn.textContent = "提交中...";

        const result = await this.submitCompanyComment(companyName, commentText);

        if (result.success) {
          UI.notify("评论提交成功", "success");
          input.value = "";
          await this.loadAndDisplayComments();
        } else {
          UI.notify(result.message || "评论提交失败", "error");
        }

        submitBtn.disabled = false;
        submitBtn.textContent = "发送";
      };

      inputContainer.append(input, submitBtn);
      commentsPanel.appendChild(inputContainer);
    },

    async loadAndDisplayComments() {
      const commentsPanel = document.querySelector("#pro-comments");
      if (!commentsPanel) return;

      const companyName = await this.getCurrentCompanyName();
      state.comments.currentCompanyName = companyName;

      if (state.comments.isLoading) return;

      state.comments.isLoading = true;
      commentsPanel.innerHTML =
        '<div style="padding: 16px; text-align: center; color: #64748b; font-size: 12px;">加载评论中...</div>';

      const result = await this.fetchCompanyComments(companyName);
      state.comments.isLoading = false;

      const comments = result.success && result.data ? result.data.records : [];
      state.comments.commentsList = comments;

      this.displayComments(comments, companyName);
    },
  };

  function toggleProcess() {
    state.isRunning = !state.isRunning;

    if (state.isRunning) {
      UI.setActivePanelTab("log");
      state.jobList = [];
      state.currentIndex = 0;
      state.stats.sessionAppliedCount = 0;
      state.stats.sessionTotalMatched = 0;

      state.includeKeywords = parseKeywords(elements.includeInput?.value || "");
      state.excludeKeywords = parseKeywords(elements.excludeInput?.value || "");
      state.salaryMin = Math.max(0, parseFloat(elements.salaryMinInput?.value) || 0);
      state.salaryMax = Math.max(0, parseFloat(elements.salaryMaxInput?.value) || 0);
      state.salaryHardMax = Math.max(
        0,
        parseFloat(elements.salaryHardMaxInput?.value) || 0
      );
      if (
        state.salaryMin > 0 &&
        state.salaryMax > 0 &&
        state.salaryMin > state.salaryMax
      ) {
        const t = state.salaryMin;
        state.salaryMin = state.salaryMax;
        state.salaryMax = t;
        if (elements.salaryMinInput)
          elements.salaryMinInput.value = state.salaryMin;
        if (elements.salaryMaxInput)
          elements.salaryMaxInput.value = state.salaryMax;
      }
      state.salaryExcludeFloorAtMax = Boolean(
        elements.salaryExcludeFloorCheckbox
          ? elements.salaryExcludeFloorCheckbox.checked
          : state.salaryExcludeFloorAtMax
      );
      state.salaryAllowUnparsed = Boolean(
        elements.salaryAllowUnparsedCheckbox
          ? elements.salaryAllowUnparsedCheckbox.checked
          : state.salaryAllowUnparsed
      );
      state.includeKeywordMatchMode = normalizeKeywordMatchMode(
        elements.includeMatchModeSelector?.value
      );
      state.locationKeywordMatchMode = KEYWORD_MATCH_MODES.ANY;
      StatePersistence.saveState();

      UI.updateControlButtonState();

      const logPanel = document.querySelector("#pro-log");
      if (logPanel) {
        logPanel.innerHTML = "";
      }

      const salaryParts = [];
      if (state.salaryMin > 0 || state.salaryMax > 0) {
        salaryParts.push(
          `${state.salaryMin || "不限"}~${state.salaryMax || "不限"}K` +
            (state.salaryMax > 0 && state.salaryExcludeFloorAtMax
              ? "（排除底薪≥上限）"
              : "")
        );
      }
      if (state.salaryHardMax > 0) {
        salaryParts.push(`最高≤${state.salaryHardMax}K`);
      }
      const salaryDesc = salaryParts.length > 0 ? salaryParts.join("｜") : "不限";

      Core.log(`开始自动海投，时间：${new Date().toLocaleTimeString()}`, "success");
      Core.log(
        `筛选条件：职位${getKeywordMatchModeLabel(
          state.includeKeywordMatchMode
        )}【${state.includeKeywords.join("、") || "不限"}】｜排除【${
          state.excludeKeywords.join("、") || "无"
        }】｜城市【${state.locationKeywords.join("、") || "不限"}】｜薪资【${salaryDesc}】`
      );

      Core.startProcessing();
    } else {
      state.isRunning = false;
      Core.runToken++;
      if (typeof Core.stopAutoScroll === "function") {
        Core.stopAutoScroll();
      }
      state.currentIndex = 0;
      UI.updateControlButtonState();
      Core.log(`已停止海投，时间：${new Date().toLocaleTimeString()}`, "warn");
    }
  }

  function toggleChatProcess() {
    state.isRunning = !state.isRunning;

    if (state.isRunning) {
      UI.setActivePanelTab("log");
      state.chatStats.pollRound = 0;
      state.chatStats.currentAction =
        settings.communicationMode === "auto" ? "启动自动轮询" : "监听新发起与回复";
      UI.updateControlButtonState();
      const modeDesc =
        settings.communicationMode === "auto"
          ? "自动轮询（顺序巡检）"
          : "仅新消息（我先打招呼→自动补模板+跟进回复）";
      Core.log(
        `开始智能聊天 [${modeDesc}]，时间：${new Date().toLocaleTimeString()}`,
        "success"
      );
      Core.log(
        `策略：仅我先打招呼[${settings.onlyFollowUpUserInitiated ? "开" : "关"}]｜模板仅发1次[${settings.autoSendIntro ? "开" : "关"}]｜要简历自动发[${settings.autoSendResumeOnRequest ? "开" : "关"}]｜拒绝自动静默[${settings.autoSkipRejected ? "开" : "关"}]`
      );
      Core.startProcessing();
    } else {
      state.isRunning = false;
      Core.runToken++;
      Core.clearMessageObserver();
      state.chatStats.currentAction = "待命";

      UI.updateControlButtonState();
      Core.log(`停止智能聊天，时间：${new Date().toLocaleTimeString()}`, "warn");
    }
  }

  const STORAGE = {
    AI_COUNT: "aiReplyCount",
    AI_DATE: "lastAiDate",
    VISITED_GREET_SET: "hasVisitedGreetSet",
  };

  function getToday() {
    return getLocalDateStr();
  }

  let _initialized = false;

  async function init() {
    if (_initialized) return;
    _initialized = true;
    try {
      ActivationManager.checkActivationStatus();
      StatePersistence.loadState();

      // 午夜跨天时同步重置内存和本地计数
      const midnight = new Date();
      midnight.setDate(midnight.getDate() + 1);
      midnight.setHours(0, 0, 0, 0);
      setTimeout(() => {
        localStorage.removeItem(STORAGE.AI_COUNT);
        localStorage.removeItem(STORAGE.AI_DATE);
        ensureDailyApplyCounterFresh();
        UI.updateStatusBar();
      }, Math.max(1000, midnight - Date.now()));

      UI.init();
      document.body.style.position = "relative";

      if (location.pathname.includes("/jobs")) {
        Core.log("BOSS海投助手 · 个人版已就绪，请配置城市与薪资后启动！", "success");
      } else if (location.pathname.includes("/chat")) {
        Core.log("BOSS海投助手 · 个人版聊天模式已就绪！", "success");
      } else if (location.pathname.includes("/notify-set")) {
        Core.log("正在自动检查招呼语设置…");
        Core.handleGreetSettingsPage();
      } else {
        Core.log("当前页面非职位/聊天页，请前往 BOSS 职位搜索页或沟通页使用。", "warn");
      }
    } catch (error) {
      console.error("初始化失败:", error);
      if (UI.notify) UI.notify("初始化失败: " + error.message, "error");
    }
  }

  const _skipAutoInit =
    typeof globalThis !== "undefined" && Boolean(globalThis.__BOSS_HELPER_SKIP_AUTO_INIT__);

  if (!_skipAutoInit) {
    if (document.readyState === "complete") {
      init();
    } else {
      window.addEventListener("load", init, { once: true });
    }

    // 轻量 SPA 路由变化监听（支持职位页/聊天页无缝自动切换面板并停止旧任务）
    (function setupLightweightRouteWatcher() {
      let lastUrl = location.href;
      const onUrlChange = () => {
        const currentUrl = location.href;
        if (currentUrl === lastUrl) return;
        lastUrl = currentUrl;

        const targetPageType = location.pathname.includes("/chat")
          ? UI.PAGE_TYPES.CHAT
          : UI.PAGE_TYPES.JOB_LIST;

        if (UI.currentPageType && UI.currentPageType !== targetPageType) {
          if (state.isRunning) {
            if (UI.currentPageType === UI.PAGE_TYPES.CHAT) {
              toggleChatProcess();
            } else {
              toggleProcess();
            }
          }
          Core.clearMessageObserver();
          DOMCache.clear();
          UI.init();
          Core.log(
            targetPageType === UI.PAGE_TYPES.CHAT
              ? "检测到切换至沟通页，已自动切换为「智能聊天」面板"
              : "检测到切换至职位页，已自动切换为「智能海投」面板",
            "success"
          );
          return;
        }

        if (
          UI.currentPageType === UI.PAGE_TYPES.JOB_LIST &&
          !state.isRunning &&
          state.ui.activePanelTab === "comments" &&
          location.pathname.includes("/jobs")
        ) {
          setTimeout(() => {
            Core.loadAndDisplayComments();
          }, 450);
        }
      };

      const wrapHistoryMethod = (methodName) => {
        const original = history[methodName];
        if (typeof original !== "function") return;
        history[methodName] = function (...args) {
          const ret = original.apply(this, args);
          setTimeout(onUrlChange, 0);
          return ret;
        };
      };
      wrapHistoryMethod("pushState");
      wrapHistoryMethod("replaceState");
      window.addEventListener("popstate", onUrlChange);
      window.addEventListener("hashchange", onUrlChange);
    })();
  }

  function addGreetingItem() {
    if (!state.settings.greetingsList) {
      state.settings.greetingsList = [];
    }

    const newGreeting = {
      id: Date.now().toString(),
      content: "",
    };

    state.settings.greetingsList.push(newGreeting);
    StatePersistence.saveState();
    renderGreetingsList();

    // 自动聚焦新条目输入框，方便直接填写
    const freshInput = document.querySelector(
      `.greeting-input[data-id="${newGreeting.id}"]`
    );
    if (freshInput) freshInput.focus();
  }

  function renderGreetingsList() {
    const greetingsList = document.getElementById("greetings-list");
    if (!greetingsList) return;

    greetingsList.innerHTML = "";

    if (
      !state.settings.greetingsList ||
      state.settings.greetingsList.length === 0
    ) {
      greetingsList.innerHTML =
        '<div style="color: #6b7280; text-align: center; padding: 20px;">暂无自我介绍内容</div>';
      return;
    }

    state.settings.greetingsList.forEach((greeting, index) => {
      const greetingElement = document.createElement("div");
      greetingElement.className = "greeting-item";
      greetingElement.style.cssText = `
        border: 1px solid #e5e7eb;
        border-radius: 6px;
        padding: 6px;
        margin-bottom: 6px;
        background: #f9fafb;
      `;

      greetingElement.innerHTML = `
        <div style="display: flex; gap: 8px; align-items: center;">
          <span style="color: #6b7280; font-size: 12px; min-width: 20px;">${index + 1}.</span>
          <div style="flex: 1;">
            <input type="text" class="greeting-input" data-id="${greeting.id}" value="${String(greeting.content || "").replace(/"/g, "&quot;")}" placeholder="输入自我介绍内容" style="
              width: 100%;
              padding: 4px 6px;
              border: 1px solid #d1d5db;
              border-radius: 3px;
              font-size: 13px;
            ">
          </div>
          <button class="delete-greeting-btn" data-id="${greeting.id}" style="
            padding: 3px 6px;
            border: 1px solid #ef4444;
            background: #fef2f2;
            color: #dc2626;
            border-radius: 3px;
            font-size: 11px;
            cursor: pointer;
            white-space: nowrap;
          ">删除</button>
        </div>
      `;

      greetingsList.appendChild(greetingElement);
    });

    attachGreetingEventListeners();
  }

  function attachGreetingEventListeners() {
    document.querySelectorAll(".delete-greeting-btn").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        const greetingId = e.target.dataset.id;
        state.settings.greetingsList = state.settings.greetingsList.filter(
          (g) => g.id !== greetingId
        );
        StatePersistence.saveState();
        renderGreetingsList();
      });
    });

    document.querySelectorAll(".greeting-input").forEach((input) => {
      input.addEventListener("input", (e) => {
        const greetingId = e.target.dataset.id;
        const greeting = state.settings.greetingsList.find(
          (g) => g.id === greetingId
        );
        if (greeting) {
          greeting.content = e.target.value;
          StatePersistence.saveState();
        }
      });
    });
  }

  function loadGreetings() {
    if (!state.settings.greetingsList) {
      state.settings.greetingsList = [];
    }
    renderGreetingsList();
  }

  // Node.js 自动化测试导出钩子（浏览器油猴环境下 module 不存在且无测试标志，零全局污染）
  const _testExports = {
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
    toggleProcess,
    toggleChatProcess,
  };
  if (typeof globalThis !== "undefined" && globalThis.__BOSS_HELPER_TEST__) {
    globalThis.__BOSS_HELPER_EXPORTS__ = _testExports;
  }
  if (typeof module !== "undefined" && module.exports) {
    module.exports = _testExports;
  }
})();
