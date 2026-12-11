// ==UserScript==
// @name         BOSS海投助手 · 个人版
// @namespace    https://github.com/Yangheyu123/boss-job-helper
// @version      2.0.1
// @description  BOSS直聘个人定制海投工具：一线优先多选城市、精准薪资区间过滤、拟人防风控与投递记录管理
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
      PROCESSED_HRS: 500,
      SENT_GREETINGS_HRS: 500,
      SENT_RESUME_HRS: 300,
      SENT_IMAGE_RESUME_HRS: 300,
      DELIVERED_RECORDS: 2000,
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

  const state = {
    isRunning: false,
    currentIndex: 0,

    includeKeywords: [],
    excludeKeywords: [],
    locationKeywords: [],
    // 期望薪资区间（K/月），0=不限
    // 规则：岗位薪资触及期望下限(max >= salaryMin)，且当启用「排除底薪≥上限」时，要求岗位底薪 < salaryMax（固定薪资=salaryMax除外）
    salaryMin: 0,
    salaryMax: 0,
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
      skipDelivered: getStoredJSON("skipDelivered", true),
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
    salaryExcludeFloorCheckbox: null,
    salaryAllowUnparsedCheckbox: null,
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
   * 详细解析 BOSS 直聘薪资文本（统一换算为 K/月）
   * 支持：8-12K、8~12K·14薪、1.2-2万、6-8千、6000-8000元/月、12-20万/年、单值 10K 等
   * 同时识别面议、日薪/时薪/周薪及私用区字体反爬字符。
   * @returns {{ range: {min:number, max:number}|null, reason: string }}
   */
  function parseSalaryDetail(text) {
    const raw = String(text || "").trim();
    if (!raw) return { range: null, reason: "empty" };
    if (/[\uE000-\uF8FF]/.test(raw)) {
      return { range: null, reason: "font_obfuscated" };
    }

    const t = raw.replace(/\s+/g, "");
    if (/面议|薪资面议/.test(t)) return { range: null, reason: "negotiable" };
    if (/元\/天|元\/日|\/天|\/日|日结/.test(t)) {
      return { range: null, reason: "daily" };
    }
    if (/元\/时|\/小时|时薪/.test(t)) return { range: null, reason: "hourly" };
    if (/元\/周|\/周/.test(t)) return { range: null, reason: "weekly" };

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
   * 评估岗位薪资是否满足期望区间配置。
   * 例如期望 8~12K，默认开启「排除底薪≥上限」时：
   * - 6-8K：max(8) >= 8 且 min(6) < 12 -> 通过（触及 8K）
   * - 10-15K：max(15) >= 8 且 min(10) < 12 -> 通过（12K 在区间内）
   * - 12-18K：min(12) 不小于 12 -> 跳过（底薪已是 12K，高一档）
   * - 12-12K：固定 12K -> 通过（不误杀）
   */
  function evaluateSalary(salaryText) {
    const min = Number(state.salaryMin) || 0;
    const max = Number(state.salaryMax) || 0;
    if (min <= 0 && max <= 0) {
      return { pass: true, parsed: true, reason: "no_limit", range: null };
    }

    const detail = parseSalaryDetail(salaryText);
    if (!detail.range) {
      return {
        pass: Boolean(state.salaryAllowUnparsed),
        parsed: false,
        reason: detail.reason,
        range: null,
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

    return {
      pass: lowerOk && upperOk,
      parsed: true,
      reason: lowerOk && upperOk ? "matched" : !lowerOk ? "below_min" : "above_max",
      range: detail.range,
    };
  }

  function isSalaryInRange(salaryText) {
    return evaluateSalary(salaryText).pass;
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
      if (cached && Date.now() - cached.time < this.maxAge) {
        return cached.element;
      }

      const element = document.querySelector(selector);
      if (element) {
        this.cache.set(selector, { element, time: Date.now() });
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
   * 已投递公司记录管理
   * 判定同一投递目标的依据：title + company + salary 归一化后拼接的 key
   * 存储：localStorage["deliveredRecords"] = JSON 数组
   */
  class DeliveredRecordManager {
    /** 归一化字段：小写 + 去首尾空白 + 折叠多余空格 */
    static _normalize(str) {
      return String(str || "")
        .trim()
        .toLowerCase()
        .replace(/\s+/g, " ");
    }

    /** 由职位/公司/薪资生成唯一 key */
    static makeKey(title, company, salary) {
      return [
        this._normalize(title),
        this._normalize(company),
        this._normalize(salary),
      ].join("|");
    }

    /**
     * 投递前查重：同公司任意职位均视为已投递
     * 每次从 localStorage 现读，保证运行中新增的记录也参与判断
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

    /** 从 localStorage 读取全部记录（数组） */
    static getAll() {
      return StorageManager.getParsedItem(
        CONFIG.STORAGE_KEYS.DELIVERED_RECORDS,
        []
      );
    }

    /** 关键词搜索（公司/职位/薪资 模糊匹配，不区分大小写） */
    static search(keyword) {
      const records = this.getAll();
      const kw = this._normalize(keyword);
      if (!kw) return records;
      return records.filter((r) =>
        `${r.company} ${r.title} ${r.salary}`
          .toLowerCase()
          .includes(kw)
      );
    }

    /**
     * 新增/更新一条投递记录
     * - key 已存在：仅更新 lastAppliedAt，保留 firstAppliedAt
     * - key 不存在：新建
     * 写入后按 lastAppliedAt 倒序，并按上限裁剪
     * @returns {boolean} 是否为新增（true）或仅更新（false）
     */
    static addRecord({ title, company, salary, location = "", hrName = "" }) {
      try {
        const titleStr = String(title || "").trim();
        const companyStr = String(company || "").trim();
        const salaryStr = String(salary || "").trim();
        // 职位 + 公司均为空时无法构成有效记录，跳过（薪资缺失允许记录）
        if (!titleStr && !companyStr) {
          Core.log("跳过记录：职位与公司均为空");
          return false;
        }
        const key = this.makeKey(titleStr, companyStr, salaryStr);
        const records = this.getAll();
        const now = Date.now();
        const existing = records.find((r) => r.key === key);

        if (existing) {
          existing.lastAppliedAt = now;
          existing.location = existing.location || location;
          existing.hrName = existing.hrName || hrName;
          // 若旧记录字段为空而本次有值，补齐
          if (!existing.title && titleStr) existing.title = titleStr;
          if (!existing.company && companyStr) existing.company = companyStr;
          if (!existing.salary && salaryStr) existing.salary = salaryStr;
          this._save(records);
          Core.log(`更新已投递记录: ${titleStr || "(未知职位)"} @ ${companyStr || "(未知公司)"}`);
          return false;
        }

        records.push({
          key,
          title: titleStr,
          company: companyStr,
          salary: salaryStr,
          location: String(location || "").trim(),
          hrName: String(hrName || "").trim(),
          firstAppliedAt: now,
          lastAppliedAt: now,
        });

        this._save(records);
        Core.log(`新增已投递记录: ${titleStr || "(未知职位)"} @ ${companyStr || "(未知公司)"}（共 ${records.length} 条）`);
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

        // 先放本地
        for (const r of local) {
          if (r && r.key) map.set(r.key, { ...r });
        }

        let added = 0;
        let updated = 0;

        for (const r of remote) {
          if (!r || !r.key) continue;
          const cur = map.get(r.key);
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
          salaryExcludeFloorAtMax: state.salaryExcludeFloorAtMax,
          salaryAllowUnparsed: state.salaryAllowUnparsed,
          includeKeywordMatchMode: state.includeKeywordMatchMode,
          locationKeywordMatchMode: state.locationKeywordMatchMode,
          dailyApplyLimit: state.settings.dailyApplyLimit,
          randomDelayEnabled: state.settings.randomDelayEnabled,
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

  class HRInteractionManager {
    /**
     * 处理HR交互
     * @param {string} hrKey - HR唯一标识
     * @param {{hrName?:string, company?:string}} [context] - 由调用方已采集的字段（聊天列表项等）
     * @returns {Promise<void>}
     */
    static async handleHRInteraction(hrKey, context = {}) {
      const hasResponded = await this.hasHRResponded();

      if (!state.hrInteractions.sentGreetingsHRs.has(hrKey)) {
        await this._handleFirstInteraction(hrKey, context);
        return;
      }

      if (
        !state.hrInteractions.sentResumeHRs.has(hrKey) ||
        !state.hrInteractions.sentImageResumeHRs.has(hrKey)
      ) {
        if (hasResponded) {
          await this._handleFollowUpResponse(hrKey);
        }
        return;
      }

      await Core.aiReply();
    }

    static async _handleFirstInteraction(hrKey, context = {}) {
      // 检查对话记录，如果已有2条以上HR消息，说明是旧对话，不重复发送打招呼
      const existingMessages = await this.countHRMessages();
      if (existingMessages >= 2) {
        Core.log(`跳过打招呼: ${hrKey}，已有${existingMessages}条对话记录`);
        return;
      }

      Core.log(`首次沟通: ${hrKey}`);
      const sentGreeting = await this.sendGreetings(context);

      if (sentGreeting) {
        StorageManager.addRecordWithLimit(
          CONFIG.STORAGE_KEYS.SENT_GREETINGS_HRS,
          hrKey,
          state.hrInteractions.sentGreetingsHRs,
          CONFIG.STORAGE_LIMITS.SENT_GREETINGS_HRS
        );

        // 记录到「已投递公司列表」（基于 职位+公司+薪资 3 要素去重）
        // 优先用调用方已采集的字段（聊天列表项），再回退到职位详情 DOM，最后回退到 hrKey 解析
        try {
          const hrName =
            (context.hrName && context.hrName.trim()) ||
            hrKey.split("-")[0] ||
            "";
          let company = (context.company && context.company.trim()) || "";
          let title = (context.jobTitle && context.jobTitle.trim()) || "";
          let salary = (context.salary && context.salary.trim()) || "";
          let location = "";

          // 详情 DOM 字段（若页面是详情页则能读到，否则留空）
          const domTitle = Core.getPositionName();
          if (domTitle) title = domTitle;
          const domCompany = await Core.getCurrentCompanyName();
          if (domCompany) company = domCompany || company;
          if (!salary) salary = Core.getSalary();
          location = Core.getJobLocation();

          // hrKey 形如 "张三-字节跳动"，若 company 仍空，尝试从 hrKey 回填
          if (!company && hrKey.includes("-")) {
            company = hrKey.split("-").slice(1).join("-") || "";
          }

          DeliveredRecordManager.addRecord({
            title,
            company,
            salary,
            location,
            hrName,
          });
        } catch (e) {
          Core.log(`记录已投递信息出错（不影响主流程）: ${e.message}`);
        }

        await this._handleResumeSending(hrKey);
      }
    }

    static async countHRMessages() {
      const chatContainer = DOMCache.get(".chat-message .im-list");
      if (!chatContainer) return 0;
      const friendMessages = chatContainer.querySelectorAll("li.message-item.item-friend");
      return friendMessages.length;
    }

    static async _handleResumeSending(hrKey) {
      if (
        state.settings.useAutoSendResume &&
        !state.hrInteractions.sentResumeHRs.has(hrKey)
      ) {
        const sentResume = await this.sendResume();
        if (sentResume) {
          StorageManager.addRecordWithLimit(
            CONFIG.STORAGE_KEYS.SENT_RESUME_HRS,
            hrKey,
            state.hrInteractions.sentResumeHRs,
            CONFIG.STORAGE_LIMITS.SENT_RESUME_HRS
          );
        }
      }

      if (
        state.settings.useAutoSendImageResume &&
        !state.hrInteractions.sentImageResumeHRs.has(hrKey)
      ) {
        const sentImageResume = await this.sendImageResume();
        if (sentImageResume) {
          StorageManager.addRecordWithLimit(
            CONFIG.STORAGE_KEYS.SENT_IMAGE_RESUME_HRS,
            hrKey,
            state.hrInteractions.sentImageResumeHRs,
            CONFIG.STORAGE_LIMITS.SENT_IMAGE_RESUME_HRS
          );
        }
      }
    }

    static async _handleFollowUpResponse(hrKey) {
      if (this.hasCardMessage()) {
        const handled = await this.handleCardMessage(hrKey);
        if (handled) {
          return;
        }
      }

      const lastMessage = await Core.getLastFriendMessageText();

      if (
        lastMessage &&
        (lastMessage.includes("简历") || lastMessage.includes("发送简历"))
      ) {
        Core.log(`HR提到"简历"，发送简历: ${hrKey}`);

        if (
          state.settings.useAutoSendImageResume &&
          !state.hrInteractions.sentImageResumeHRs.has(hrKey)
        ) {
          const sentImageResume = await this.sendImageResume();
          if (sentImageResume) {
            state.hrInteractions.sentImageResumeHRs.add(hrKey);
            StatePersistence.saveState();
            Core.log(`已向 ${hrKey} 发送图片简历`);
            return;
          }
        }

        if (!state.hrInteractions.sentResumeHRs.has(hrKey)) {
          const sentResume = await this.sendResume();
          if (sentResume) {
            state.hrInteractions.sentResumeHRs.add(hrKey);
            StatePersistence.saveState();
            Core.log(`已向 ${hrKey} 发送简历`);
          }
        }
      }
    }

    /**
     * 发送自定义回复
     * @param {string} replyText - 回复文本
     * @returns {Promise<boolean>} 是否发送成功
     */
    static async sendCustomReply(replyText) {
      try {
        const inputBox = await Core.waitForElement("#chat-input");
        if (!inputBox) {
          Core.log("未找到聊天输入框");
          return false;
        }

        inputBox.textContent = "";
        inputBox.focus();
        document.execCommand("insertText", false, replyText);
        await Core.delay(CONFIG.OPERATION_INTERVAL / 10);

        const sendButton = DOMCache.get(".btn-send");
        if (sendButton) {
          await Core.simulateClick(sendButton);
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

        return true;
      } catch (error) {
        ErrorHandler.handle(error, 'HRInteractionManager.sendCustomReply');
        Core.log(`发送自定义回复出错: ${error.message}`);
        return false;
      }
    }

    static async hasHRResponded() {
      await Core.delay(state.settings.actionDelays.click);

      const chatContainer = DOMCache.get(".chat-message .im-list");
      if (!chatContainer) return false;

      const friendMessages = Array.from(
        chatContainer.querySelectorAll("li.message-item.item-friend")
      );
      return friendMessages.length > 0;
    }

    static hasCardMessage() {
      try {
        const chatContainer = DOMCache.get(".chat-message .im-list");
        if (!chatContainer) return false;

        const friendMessages = Array.from(
          chatContainer.querySelectorAll("li.message-item.item-friend")
        );
        if (friendMessages.length === 0) return false;

        const lastMessageEl = friendMessages[friendMessages.length - 1];
        const cardWrap = lastMessageEl.querySelector(".message-card-wrap");
        return cardWrap !== null;
      } catch (error) {
        Core.log(`检测卡片消息出错: ${error.message}`);
        return false;
      }
    }

    static async handleCardMessage(hrKey) {
      try {
        const chatContainer = DOMCache.get(".chat-message .im-list");
        if (!chatContainer) {
          Core.log("未找到聊天容器");
          return false;
        }

        const friendMessages = Array.from(
          chatContainer.querySelectorAll("li.message-item.item-friend")
        );
        if (friendMessages.length === 0) {
          Core.log("未找到HR消息");
          return false;
        }

        const lastMessageEl = friendMessages[friendMessages.length - 1];
        const cardButtons = lastMessageEl.querySelectorAll(".card-btn");

        if (!cardButtons || cardButtons.length === 0) {
          Core.log("未找到卡片按钮");
          return false;
        }

        for (const btn of cardButtons) {
          if (btn.textContent.trim() === "同意") {
            await Core.simulateClick(btn);
            await Core.delay(state.settings.actionDelays.click);
            return true;
          }
        }

        Core.log(`未找到"同意"按钮`);
        return false;
      } catch (error) {
        Core.log(`处理卡片消息出错: ${error.message}`);
        return false;
      }
    }

    /**
     * 根据职位JD用AI微调打招呼语
     * @param {string} baseGreeting - 原始打招呼语
     * @param {{jobTitle?:string, jd?:string}} context - 职位上下文
     * @returns {Promise<string|null>} 微调后的打招呼语；失败/超时/输出异常返回 null，调用方回退原文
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
        ErrorHandler.handle(error, 'HRInteractionManager.tailorGreetingWithAI');
        Core.log(`AI微调打招呼语出错: ${error.message}`);
        return null;
      }
    }

    /**
     * 逐条发送打招呼语
     * @param {{jobTitle?:string, company?:string, salary?:string, jd?:string}} [context] - 职位上下文（含JD时首条打招呼语AI微调）
     * @returns {Promise<boolean>} 是否发送成功
     */
    static async sendGreetings(context = {}) {
      try {
        if (
          !state.settings.greetingsList ||
          state.settings.greetingsList.length === 0
        ) {
          return false;
        }

        let firstSentDone = false;
        for (let i = 0; i < state.settings.greetingsList.length; i++) {
          const greeting = state.settings.greetingsList[i];
          if (!greeting.content || !greeting.content.trim()) {
            continue;
          }
          let content = greeting.content;

          // 仅微调实际发送的第一条打招呼语；AI失败/超时自动回退原文
          if (
            !firstSentDone &&
            state.settings.aiGreetingEnabled &&
            context.jd
          ) {
            const tailored = await this.tailorGreetingWithAI(content, context);
            if (tailored) {
              content = tailored;
              Core.log(`AI已按JD微调打招呼语：${content}`);
            } else {
              Core.log("AI微调打招呼语未生效，使用原始打招呼语");
            }
          }
          firstSentDone = true;

          Core.log(
            `发送自我介绍：第${i + 1}条/共${state.settings.greetingsList.length}条`
          );
          await this.sendCustomReply(content);
          await Core.delay(state.settings.actionDelays.click);
        }

        return true;
      } catch (error) {
        Core.log(`发送自我介绍出错: ${error.message}`);
        return false;
      }
    }

    static _findMatchingResume(resumeItems, positionName) {
      try {
        const positionNameLower = positionName.toLowerCase();
        const twoCharKeywords = Core.extractTwoCharKeywords(positionNameLower);

        for (const keyword of twoCharKeywords) {
          for (const item of resumeItems) {
            const resumeNameElement = item.querySelector(".resume-name");
            if (!resumeNameElement) continue;

            const resumeName = resumeNameElement.textContent
              .trim()
              .toLowerCase();

            if (resumeName.includes(keyword)) {
              const resumeNameText = resumeNameElement.textContent.trim();
              Core.log(`智能匹配: "${resumeNameText}" 依据: "${keyword}"`);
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

    static async sendResume() {
      try {
        const resumeBtn = await Core.waitForElement(() => {
          return [...document.querySelectorAll(".toolbar-btn")].find(
            (el) => el.textContent.trim() === "发简历"
          );
        });

        if (!resumeBtn) {
          Core.log("无法发送简历，未找到发简历按钮");
          return false;
        }

        if (resumeBtn.classList.contains("unable")) {
          Core.log("对方未回复，您无权发送简历");
          return false;
        }

        let positionName = Core.getPositionName();
        if (!positionName) {
          Core.log("未找到岗位名称元素");
        }

        await Core.simulateClick(resumeBtn);
        await Core.smartDelay(state.settings.actionDelays.click, "click");
        await Core.smartDelay(800, "resume_load");

        const confirmDialog = document.querySelector(
          ".panel-resume.sentence-popover"
        );
        if (confirmDialog) {
          Core.log("您只有一份附件简历");

          const confirmBtn = confirmDialog.querySelector(".btn-sure-v2");
          if (!confirmBtn) {
            Core.log("未找到确认按钮");
            return false;
          }

          await Core.simulateClick(confirmBtn);
          return true;
        }

        const resumeList = await Core.waitForElement("ul.resume-list");
        if (!resumeList) {
          Core.log("未找到简历列表");
          return false;
        }

        const resumeItems = Array.from(
          resumeList.querySelectorAll("li.list-item")
        );
        if (resumeItems.length === 0) {
          Core.log("未找到简历列表项");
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
          const resumeName = selectedResumeItem
            .querySelector(".resume-name")
            .textContent.trim();
          Core.log('使用第一个简历: "' + resumeName + '"');
        }

        await Core.simulateClick(selectedResumeItem);
        await Core.smartDelay(state.settings.actionDelays.click, "click");
        await Core.smartDelay(500, "selection");

        const sendBtn = await Core.waitForElement(
          "button.btn-v2.btn-sure-v2.btn-confirm"
        );
        if (!sendBtn) {
          Core.log("未找到发送按钮");
          return false;
        }

        if (sendBtn.disabled) {
          Core.log("发送按钮不可用，可能简历未正确选择");
          return false;
        }

        await Core.simulateClick(sendBtn);
        return true;
      } catch (error) {
        Core.log(`发送简历出错: ${error.message}`);
        return false;
      }
    }

    static selectImageResume(positionName) {
      try {
        const positionNameLower = positionName.toLowerCase();

        if (state.settings.imageResumes.length === 1) {
          return state.settings.imageResumes[0];
        }

        const twoCharKeywords = Core.extractTwoCharKeywords(positionNameLower);

        for (const keyword of twoCharKeywords) {
          for (const resume of state.settings.imageResumes) {
            const resumeNameLower = resume.path.toLowerCase();

            if (resumeNameLower.includes(keyword)) {
              Core.log(`智能匹配: "${resume.path}" 依据: "${keyword}"`);
              return resume;
            }
          }
        }

        return state.settings.imageResumes[0];
      } catch (error) {
        Core.log(`选择图片简历出错: ${error.message}`);
        return state.settings.imageResumes[0] || null;
      }
    }

    static async sendImageResume() {
      try {
        if (
          !state.settings.useAutoSendImageResume ||
          !state.settings.imageResumes ||
          state.settings.imageResumes.length === 0
        ) {
          return false;
        }

        let positionName = Core.getPositionName();
        if (!positionName) {
          Core.log("未找到岗位名称元素");
        }

        const selectedResume = this.selectImageResume(positionName);

        if (!selectedResume || !selectedResume.data) {
          Core.log("没有可发送的图片简历数据");
          return false;
        }

        const imageSendBtn = await Core.waitForElement(
          '.toolbar-btn-content.icon.btn-sendimg input[type="file"]'
        );
        if (!imageSendBtn) {
          Core.log("未找到图片发送按钮");
          return false;
        }

        const byteCharacters = atob(selectedResume.data.split(",")[1]);
        const byteNumbers = new Array(byteCharacters.length);
        for (let i = 0; i < byteCharacters.length; i++) {
          byteNumbers[i] = byteCharacters.charCodeAt(i);
        }
        const byteArray = new Uint8Array(byteNumbers);
        const blob = new Blob([byteArray], { type: "image/jpeg" });

        const file = new File([blob], selectedResume.path, {
          type: "image/jpeg",
          lastModified: new Date().getTime(),
        });

        const dataTransfer = new DataTransfer();
        dataTransfer.items.add(file);

        imageSendBtn.files = dataTransfer.files;

        const event = new Event("change", { bubbles: true });
        imageSendBtn.dispatchEvent(event);
        return true;
      } catch (error) {
        Core.log(`发送图片出错: ${error.message}`);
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
      if (this.currentPageType === this.PAGE_TYPES.JOB_LIST) {
        document.addEventListener("click", (e) => {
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
      }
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

      buttonContainer.append(deliveredBtn, settingsBtn, closeBtn);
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
      titleHead.innerHTML = `<span class="bh-section-title">聊天筛选与模式</span>`;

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
      modeLabel.textContent = "沟通模式";
      modeLabel.style.cssText = "font-size: 12px; color: #475569; white-space: nowrap;";

      const modeSelect = document.createElement("select");
      modeSelect.id = "communication-mode-selector";
      modeSelect.className = "bh-select";
      modeSelect.innerHTML = `
        <option value="new-only">仅新消息</option>
        <option value="auto">自动轮询</option>
      `;
      row2.append(modeLabel, modeSelect);

      elements.communicationIncludeInput = includeInput;
      elements.communicationModeSelector = modeSelect;
      elements.communicationMatchModeSelector = matchSelect;

      modeSelect.addEventListener("change", (e) => {
        settings.communicationMode = e.target.value;
        saveSettings();
      });

      includeInput.addEventListener("input", (e) => {
        settings.communicationIncludeKeywords = e.target.value;
        saveSettings();
      });

      matchSelect.addEventListener("change", (e) => {
        settings.communicationKeywordMatchMode = normalizeKeywordMatchMode(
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

      container.append(titleHead, row1, row2, elements.controlBtn);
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

      const salaryChecks = document.createElement("div");
      salaryChecks.className = "bh-check-row";

      const excludeFloorLabel = document.createElement("label");
      excludeFloorLabel.className = "bh-check-label";
      excludeFloorLabel.title =
        "例如期望 8~12K 时：接受 6-8K、10-15K，但排除底薪起步即 12K 的 12-18K / 12-20K";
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
        "勾选则放行面议/日薪/加密字体岗位并在日志汇总；取消则直接跳过";
      const allowUnparsedCb = document.createElement("input");
      allowUnparsedCb.type = "checkbox";
      allowUnparsedCb.id = "salary-allow-unparsed";
      allowUnparsedLabel.append(
        allowUnparsedCb,
        document.createTextNode("放行面议/未解析")
      );

      salaryChecks.append(excludeFloorLabel, allowUnparsedLabel);
      salaryCard.append(salaryRow, salaryChecks);

      // 绑定元素引用
      elements.includeInput = includeInput;
      elements.excludeInput = excludeInput;
      elements.includeMatchModeSelector = includeModeSelect;
      elements.salaryMinInput = salaryMinInput;
      elements.salaryMaxInput = salaryMaxInput;
      elements.salaryExcludeFloorCheckbox = excludeFloorCb;
      elements.salaryAllowUnparsedCheckbox = allowUnparsedCb;

      // 实时同步状态并防抖持久化
      const syncKeywordAndSalary = () => {
        state.includeKeywords = parseKeywords(includeInput.value);
        state.excludeKeywords = parseKeywords(excludeInput.value);
        state.includeKeywordMatchMode = normalizeKeywordMatchMode(
          includeModeSelect.value
        );
        state.salaryMin = Math.max(0, parseFloat(salaryMinInput.value) || 0);
        state.salaryMax = Math.max(0, parseFloat(salaryMaxInput.value) || 0);
        state.salaryExcludeFloorAtMax = Boolean(excludeFloorCb.checked);
        state.salaryAllowUnparsed = Boolean(allowUnparsedCb.checked);
        this._autoSaveDebounced();
      };

      includeInput.addEventListener("input", syncKeywordAndSalary);
      excludeInput.addEventListener("input", syncKeywordAndSalary);
      includeModeSelect.addEventListener("change", syncKeywordAndSalary);
      salaryMinInput.addEventListener("input", syncKeywordAndSalary);
      salaryMaxInput.addEventListener("input", syncKeywordAndSalary);
      excludeFloorCb.addEventListener("change", syncKeywordAndSalary);
      allowUnparsedCb.addEventListener("change", syncKeywordAndSalary);

      // 渲染城市多选卡片内容
      this.renderCitySelector();

      elements.controlBtn = this._createTextButton(
        "▶ 启动海投",
        "linear-gradient(135deg, #3b82f6, #2563eb)",
        () => toggleProcess()
      );

      wrapper.append(keywordCard, cityCard, salaryCard, elements.controlBtn);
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
   * 构建「投递记录」面板内容（列表 + 搜索 + 清除 + WebDAV 配置 + 导入导出）
   * 返回面板根 div（调用方可继续设置 id / display）
   */
  function createDeliveredRecordsPanel() {
    const panel = document.createElement("div");
    panel.style.cssText = `display: flex; flex-direction: column; gap: 16px;`;

    // ---- 查重开关区 ----
    const skipDeliveredSettingResult = createSettingItem(
      "跳过已投递公司",
      "开启后对已投递过的公司不再重复投递（同公司任意职位均跳过）",
      () => document.querySelector("#toggle-skip-delivered")
    );

    const skipDeliveredSetting = skipDeliveredSettingResult.settingItem;
    const skipDeliveredDescriptionContainer =
      skipDeliveredSettingResult.descriptionContainer;

    const skipDeliveredToggle = createToggleSwitch(
      "skip-delivered",
      settings.skipDelivered,
      (checked) => {
        settings.skipDelivered = checked;
        state.settings.skipDelivered = checked;
      }
    );

    skipDeliveredDescriptionContainer.append(skipDeliveredToggle);
    panel.append(skipDeliveredSetting);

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
    recordsTitle.textContent = "已投递公司";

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
    searchInput.placeholder = "搜索 公司 / 职位 / 薪资…";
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

    // 初次渲染列表
    renderDeliveredRecordsInto(listContainer, "");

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

            const slider = document.querySelector(
              "#toggle-auto-send-image-resume .toggle-slider"
            );
            const container = document.querySelector(
              "#toggle-auto-send-image-resume .toggle-switch"
            );

            container.style.backgroundColor = "#e5e7eb";
            slider.style.transform = "translateX(0)";
            document.querySelector(
              "#toggle-auto-send-image-resume input"
            ).checked = false;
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
    hiddenFileInput.accept = ".jpg,.jpeg";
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
        state.settings.imageResumes.splice(index, 1);

        resumeItem.remove();

        if (state.settings.imageResumes.length === 0) {
          state.settings.useAutoSendImageResume = false;
          const toggleInput = document.querySelector(
            "#toggle-auto-send-image-resume input"
          );
          if (toggleInput) {
            toggleInput.checked = false;
            toggleInput.dispatchEvent(new Event("change"));
          }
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
        if (!fileName.endsWith('.jpg') && !fileName.endsWith('.jpeg')) {
          if (typeof showNotification !== "undefined") {
            showNotification("仅支持JPG格式的图片文件", "error");
          } else {
            alert("仅支持JPG格式的图片文件");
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
            const toggleInput = document.querySelector(
              "#toggle-auto-send-image-resume input"
            );
            if (toggleInput) {
              toggleInput.checked = true;
              toggleInput.dispatchEvent(new Event("change"));
            }
          }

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
    _syncToggleVisual("toggle-skip-delivered", settings.skipDelivered);
    _syncToggleVisual("toggle-auto-send-resume", settings.useAutoSendResume);
    _syncToggleVisual("toggle-exclude-headhunters", settings.excludeHeadhunters);
    _syncToggleVisual("toggle-random-delay", settings.randomDelayEnabled);
    _syncToggleVisual(
      "toggle-auto-send-image-resume",
      settings.useAutoSendImageResume &&
        settings.imageResumes &&
        settings.imageResumes.length > 0
    );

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
        toggleProcess();
      }
    },

    async startProcessing() {
      const token = ++this.runToken;
      if (this.isLoopActive) return;
      this.isLoopActive = true;

      try {
        if (location.pathname.includes("/jobs")) {
          await this.autoScrollJobList(token);
        }

        while (state.isRunning && this.runToken === token) {
          if (location.pathname.includes("/jobs")) {
            await this.processJobList(token);
          } else if (location.pathname.includes("/chat")) {
            await this.handleChatPage();
          }
          if (!state.isRunning || this.runToken !== token) break;
          await this.humanDelay(CONFIG.BASIC_INTERVAL);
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

          const cardSalaryText = (
            card.querySelector(".salary")?.textContent ||
            card.querySelector(".job-salary")?.textContent ||
            card.querySelector(".salary-text")?.textContent ||
            ""
          ).trim();
          const salaryEval = evaluateSalary(cardSalaryText);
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

          // 已投递公司查重：同公司任意职位均跳过
          if (settings.skipDelivered) {
            const companyName = (
              card.querySelector(".company-name")?.textContent ||
              card.querySelector("[class*='company-name']")?.textContent ||
              card.querySelector(".company-info a")?.textContent ||
              ""
            ).trim();
            if (companyName && DeliveredRecordManager.isDelivered(companyName)) {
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
          skipParts.push(`已投公司 ${skippedDeliveredCount}`);

        this.log(
          `扫描 ${allCards.length} 个职位 → 命中 ${state.jobList.length} 个` +
            (skipParts.length ? `（跳过：${skipParts.join(" / ")}）` : ""),
          state.jobList.length > 0 ? "success" : "warn"
        );

        if (unparsedSalaryCount > 0 && (state.salaryMin > 0 || state.salaryMax > 0)) {
          const policyText = state.salaryAllowUnparsed ? "默认放行" : "已跳过";
          const fontNote =
            fontObfuscatedCount > 0
              ? `（含 ${fontObfuscatedCount} 个加密字体薪资）`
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

      // 详情级薪资兜底校验（防止卡片上薪资缺失或延迟渲染导致漏判）
      const detailSalary = Core.getSalary();
      if (detailSalary) {
        const detailSalaryEval = evaluateSalary(detailSalary);
        if (detailSalaryEval.parsed && !detailSalaryEval.pass) {
          this.log(`跳过：详情薪资 "${detailSalary}" 不符合期望区间`);
          state.currentIndex++;
          UI.updateStatusBar();
          return;
        }
      }

      // 详情级查重双保险：卡片公司名可能抓不到或不一致，用详情面板的公司名再查一次
      const detailCompany = ((await Core.getCurrentCompanyName()) || "").trim();
      const detailTitle = Core.getPositionName() || "未知职位";
      const detailLocation = Core.getJobLocation() || "";
      if (
        settings.skipDelivered &&
        detailCompany &&
        DeliveredRecordManager.isDelivered(detailCompany)
      ) {
        this.log(`跳过已投递公司：${detailCompany}（${detailTitle}）`);
        state.currentIndex++;
        UI.updateStatusBar();
        return;
      }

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
          `跳过（${btnText || "已沟通"}）：${detailTitle} @ ${detailCompany || "未知公司"}`
        );
        return;
      }

      this.log(
        `正在沟通 [${state.currentIndex}/${state.jobList.length}]：${detailTitle} · ${detailSalary || "薪资未知"} @ ${detailCompany || "未知公司"}（${activeTime}）`
      );

      // 暂存当前职位上下文（含JD），供聊天页微调打招呼语和补全投递记录使用
      try {
        localStorage.setItem(
          CONFIG.STORAGE_KEYS.PENDING_JOB_CONTEXT,
          JSON.stringify({
            title: detailTitle,
            company: detailCompany,
            salary: detailSalary,
            jd: Core.getJobDescription(),
            ts: Date.now(),
          })
        );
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
        const hrName = (
          document.querySelector(".job-boss-info .name")?.textContent ||
          document.querySelector(".boss-info-attr")?.previousElementSibling?.textContent ||
          ""
        ).trim();
        DeliveredRecordManager.addRecord({
          title: detailTitle,
          company: detailCompany,
          salary: detailSalary,
          location: detailLocation,
          hrName,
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

    async handleChatPage() {
      const latestChatLi = await this.waitForElement(this.getLatestChatLi);
      if (!latestChatLi) return;

      const nameEl = latestChatLi.querySelector(".name-text");
      const companyEl = latestChatLi.querySelector(
        ".name-box span:nth-child(2)"
      );
      const name = (nameEl?.textContent || "未知").trim();
      const company = (companyEl?.textContent || "").trim();
      const hrKey = `${name}-${company}`.toLowerCase();

      // 如果当前正在监控同一个 HR，且 observer 正常，则跳过繁重逻辑
      if (this.currentMonitoredHR === hrKey && this.messageObserver) {
        return;
      }

      this.currentMonitoredHR = hrKey;
      this.resetMessageState();

      if (this.messageObserver) {
        this.messageObserver.disconnect();
        this.messageObserver = null;
      }

      if (
        settings.communicationIncludeKeywords &&
        settings.communicationIncludeKeywords.trim()
      ) {
        await this.simulateClick(latestChatLi.querySelector(".figure"));
        await this.delay(CONFIG.OPERATION_INTERVAL * 2);

        const positionName = this.getPositionName();
        const includeKeywords = parseKeywords(
          settings.communicationIncludeKeywords
        );

        const isMatch = matchKeywords(
          positionName,
          includeKeywords,
          settings.communicationKeywordMatchMode
        );

        if (!isMatch) {
          this.log(
            `跳过岗位，未满足${getKeywordMatchModeLabel(
              settings.communicationKeywordMatchMode
            )}[${includeKeywords.join(", ")}]`
          );

          if (settings.communicationMode === "auto") {
            await this.scrollUserList();
          }
          return;
        }
      }

      if (!latestChatLi.classList.contains("last-clicked")) {
        await this.simulateClick(latestChatLi.querySelector(".figure"));
        latestChatLi.classList.add("last-clicked");

        await this.delay(CONFIG.OPERATION_INTERVAL);
        await HRInteractionManager.handleHRInteraction(hrKey, {
          hrName: name,
          company,
          ...this.consumePendingJobContext(company),
        });

        if (settings.communicationMode === "auto") {
          await this.scrollUserList();
        }
      }

      await this.setupMessageObserver(hrKey);
    },

    async scrollUserList() {
      const userListContent = document.querySelector(".user-list-content");
      if (userListContent) {
        const totalHeight = userListContent.scrollHeight;
        const clientHeight = userListContent.clientHeight;
        const maxScrollTop = totalHeight - clientHeight;

        if (maxScrollTop <= 0) {
          return;
        }

        const scrollSteps = Math.floor(Math.random() * 3) + 3;

        for (let i = 0; i < scrollSteps; i++) {
          const randomTop = Math.floor(Math.random() * maxScrollTop);

          userListContent.scrollTo({
            top: randomTop,
            behavior: "smooth",
          });

          const randomDelay = Math.floor(Math.random() * 2000) + 1000;
          await this.delay(randomDelay);
        }

        const finalPosition = Math.random() > 0.5 ? maxScrollTop : 0;
        userListContent.scrollTo({
          top: finalPosition,
          behavior: "smooth",
        });
      }
    },

    resetMessageState() {
      this.lastProcessedMessage = null;
      this.processingMessage = false;
    },

    async setupMessageObserver(hrKey) {
      const chatContainer = await this.waitForElement(".chat-message .im-list");
      if (!chatContainer) return;

      this.messageObserver = new MutationObserver(async (mutations) => {
        if (this.processingMessage) return;

        let hasNewFriendMessage = false;
        for (const mutation of mutations) {
          if (mutation.type === "childList" && mutation.addedNodes.length > 0) {
            hasNewFriendMessage = Array.from(mutation.addedNodes).some((node) =>
              node.classList?.contains("item-friend")
            );
            if (hasNewFriendMessage) break;
          }
        }

        if (hasNewFriendMessage) {
          await this.handleNewMessage(hrKey);
        }
      });

      this.messageObserver.observe(chatContainer, {
        childList: true,
        subtree: true,
      });
    },

    async handleNewMessage(hrKey) {
      if (!state.isRunning) return;
      if (this.processingMessage) return;

      this.processingMessage = true;

      try {
        await this.delay(CONFIG.OPERATION_INTERVAL);

        const lastMessage = await this.getLastFriendMessageText();
        if (!lastMessage) return;

        const cleanedMessage = this.cleanMessage(lastMessage);
        const shouldSendResumeOnly = cleanedMessage.includes("简历");

        if (cleanedMessage === this.lastProcessedMessage) return;

        this.lastProcessedMessage = cleanedMessage;
        this.log(`已同意交换，对方: ${lastMessage}`);

        await this.delay(CONFIG.DELAYS.MEDIUM_SHORT);
        const updatedMessage = await this.getLastFriendMessageText();
        if (
          updatedMessage &&
          this.cleanMessage(updatedMessage) !== cleanedMessage
        ) {
          await this.handleNewMessage(hrKey);
          return;
        }

        const autoSendResume = settings.useAutoSendResume;
        const autoReplyEnabled = settings.autoReply;

        if (shouldSendResumeOnly && autoSendResume) {
          this.log('对方提到"简历"，正在发送简历');
          const sent = await HRInteractionManager.sendResume();
          if (sent) {
            state.hrInteractions.sentResumeHRs.add(hrKey);
            StatePersistence.saveState();
            this.log(`已向 ${hrKey} 发送简历`);
          }
        } else if (autoReplyEnabled) {
          await HRInteractionManager.handleHRInteraction(hrKey);
        }

        await this.delay(CONFIG.DELAYS.MEDIUM_SHORT);
      } catch (error) {
        this.log(`处理消息出错: ${error.message}`);
      } finally {
        this.processingMessage = false;
      }
    },

    cleanMessage(message) {
      if (!message) return "";

      let clean = message.replace(/<[^>]*>/g, "");
      clean = clean
        .trim()
        .replace(/\s+/g, " ")
        .replace(/[\u200B-\u200D\uFEFF]/g, "");
      return clean;
    },

    getLatestChatLi() {
      return document.querySelector(
        'ul[role="group"] li[role="listitem"][class]:has(.friend-content-warp)'
      );
    },

    getPositionName() {
      try {
        const positionNameElement =
          Core.getCachedElement(".position-name", true) ||
          Core.getCachedElement(".job-name", true) ||
          Core.getCachedElement(
            '[class*="position-content"] .left-content .position-name',
            true
          ) ||
          document.querySelector(".position-name") ||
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
     * 读取并消费列表页暂存的职位上下文（含JD），传给打招呼流程
     * 校验时效（10分钟）与公司一致性，防止把上一个职位的JD用到当前会话
     * @param {string} chatCompany - 聊天会话列表项里显示的公司名
     * @returns {{jobTitle:string, company:string, salary:string, jd:string}} 校验通过返回上下文，否则空对象
     */
    consumePendingJobContext(chatCompany) {
      const storageKey = CONFIG.STORAGE_KEYS.PENDING_JOB_CONTEXT;
      try {
        const raw = localStorage.getItem(storageKey);
        if (!raw) return {};

        const ctx = JSON.parse(raw);
        if (!ctx || typeof ctx !== "object") {
          localStorage.removeItem(storageKey);
          return {};
        }
        if (!ctx.jd || !String(ctx.jd).trim()) {
          localStorage.removeItem(storageKey);
          return {};
        }
        if (Date.now() - (ctx.ts || 0) > CONFIG.PENDING_JOB_CONTEXT_TTL_MS) {
          localStorage.removeItem(storageKey);
          return {};
        }

        // 公司名一致才可用（聊天列表公司名可能被截断，做双向包含式校验）
        const normalize = (s) =>
          String(s || "")
            .trim()
            .toLowerCase()
            .replace(/\s+/g, "");
        const pendingCompany = normalize(ctx.company);
        const currentCompany = normalize(chatCompany);
        const companyMatch =
          pendingCompany &&
          currentCompany &&
          (pendingCompany === currentCompany ||
            pendingCompany.includes(currentCompany) ||
            currentCompany.includes(pendingCompany));
        if (!companyMatch) {
          // 公司对不上说明当前会话不是这个上下文对应的职位，保留待真正对应会话消费
          return {};
        }

        localStorage.removeItem(storageKey);
        this.log(`已匹配职位上下文：${ctx.title || "未知职位"} @ ${ctx.company || "未知公司"}`);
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
     * 读取当前职位详情页的薪资（多候选选择器回退，读不到返回空串）
     */
    getSalary() {
      try {
        const selectors = [
          ".salary",
          ".job-salary",
          ".salary-desc",
          ".salary-range",
          '[class*="position-content"] .salary',
          ".job-detail .salary",
          ".info-public .salary",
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
        Core.log(`获取薪资出错: ${e.message}`);
        return "";
      }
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

    async aiReply() {
      if (!state.isRunning) return;
      try {
        const autoReplyEnabled = JSON.parse(
          localStorage.getItem("autoReply") || "false"
        );
        if (!autoReplyEnabled) {
          return false;
        }

        const lastMessage = await this.getLastFriendMessageText();
        if (!lastMessage) return false;

        const today = new Date().toISOString().split("T")[0];
        if (state.ai.lastAiDate !== today) {
          state.ai.replyCount = 0;
          state.ai.lastAiDate = today;
          StatePersistence.saveState();
        }

        const maxReplies = 10;
        if (state.ai.replyCount >= maxReplies) {
          this.log(`AI回复已达上限`);
          return false;
        }

        const aiReplyText = await this.requestAi(lastMessage);
        if (!aiReplyText) return false;

        this.log(`AI回复: ${aiReplyText.slice(0, 30)}...`);
        state.ai.replyCount++;
        StatePersistence.saveState();

        const inputBox = await this.waitForElement("#chat-input");
        if (!inputBox) return false;

        inputBox.textContent = "";
        inputBox.focus();
        document.execCommand("insertText", false, aiReplyText);
        await this.delay(CONFIG.OPERATION_INTERVAL / 10);

        const sendButton = DOMCache.get(".btn-send");
        if (sendButton) {
          await this.simulateClick(sendButton);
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

        return true;
      } catch (error) {
        ErrorHandler.handle(error, 'Core.aiReply');
        this.log(`AI回复出错: ${error.message}`);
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
        const chatContainer = DOMCache.get(".chat-message .im-list");
        if (!chatContainer) return null;

        const friendMessages = Array.from(
          chatContainer.querySelectorAll("li.message-item.item-friend")
        );
        if (friendMessages.length === 0) return null;

        const lastMessageEl = friendMessages[friendMessages.length - 1];
        const textEl = lastMessageEl.querySelector(".text span");
        return textEl?.textContent?.trim() || null;
      } catch (error) {
        ErrorHandler.handle(error, 'Core.getLastFriendMessageText');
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

      dispatchMouseEvent("mouseover");
      await this.delay(CONFIG.DELAYS.SHORT);
      dispatchMouseEvent("mousemove");
      await this.delay(CONFIG.DELAYS.SHORT);
      dispatchMouseEvent("mousedown", { button: 0 });
      await this.delay(CONFIG.DELAYS.SHORT);
      dispatchMouseEvent("mouseup", { button: 0 });
      await this.delay(CONFIG.DELAYS.SHORT);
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

      const salaryDesc =
        state.salaryMin > 0 || state.salaryMax > 0
          ? `${state.salaryMin || "不限"}~${state.salaryMax || "不限"}K` +
            (state.salaryMax > 0 && state.salaryExcludeFloorAtMax
              ? "（排除底薪≥上限）"
              : "")
          : "不限";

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
      UI.updateControlButtonState();
      Core.log(`开始智能聊天，时间：${new Date().toLocaleTimeString()}`, "success");
      Core.startProcessing();
    } else {
      state.isRunning = false;
      Core.runToken++;

      if (Core.messageObserver) {
        Core.messageObserver.disconnect();
        Core.messageObserver = null;
      }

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

  if (document.readyState === "complete") {
    init();
  } else {
    window.addEventListener("load", init, { once: true });
  }

  // 轻量 SPA 路由变化监听（替代全文档 MutationObserver，零性能损耗）
  (function setupLightweightRouteWatcher() {
    let lastUrl = location.href;
    const onUrlChange = () => {
      const currentUrl = location.href;
      if (currentUrl === lastUrl) return;
      lastUrl = currentUrl;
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
})();
