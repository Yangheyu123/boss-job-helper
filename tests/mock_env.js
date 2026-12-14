"use strict";

/**
 * Boss_helper.js 自动化测试专用轻量 DOM/BOM Mock（零第三方依赖）。
 *
 * 高保真能力：
 * - 选择器引擎：tag / #id / .class / [attr] / [attr=] / [attr*=] / [attr^=] / [attr$=] /
 *   :first-child / :nth-child(n) / 后代组合器 / 逗号分组（querySelector / querySelectorAll / closest / matches）
 * - 元素行为：classList / children / textContent / dataset / getAttribute /
 *   appendChild / removeChild / remove / firstChild / lastElementChild / isConnected /
 *   getBoundingClientRect / scrollIntoView / focus / blur / offsetParent
 * - 事件系统：addEventListener / dispatchEvent（带冒泡）/ click()，MouseEvent 系列带坐标
 * - BOM：localStorage / location / history / getComputedStyle / MutationObserver /
 *   Event / MouseEvent / KeyboardEvent / InputEvent / File / Blob / DataTransfer /
 *   requestAnimationFrame / CryptoJS（可逆加密）/ document.execCommand
 * - BOSS 聊天页模拟器：联系人列表（未读红点/预览文本/选中态）+ 会话窗口（消息气泡/系统提示/
 *   求简历与交换联系方式卡片）+ 输入框/发送按钮（真实追加我方气泡）+ 「发简历」工具栏与
 *   附件简历弹窗（选择→确认→落地我方简历卡片）。
 */

class LocalStorageMock {
  constructor(seed) {
    this._map = new Map(Object.entries(seed || {}));
  }
  get length() {
    return this._map.size;
  }
  key(i) {
    const keys = Array.from(this._map.keys());
    return i >= 0 && i < keys.length ? keys[i] : null;
  }
  getItem(k) {
    k = String(k);
    return this._map.has(k) ? this._map.get(k) : null;
  }
  setItem(k, v) {
    this._map.set(String(k), String(v));
  }
  removeItem(k) {
    this._map.delete(String(k));
  }
  clear() {
    this._map.clear();
  }
  dump() {
    return Object.fromEntries(this._map);
  }
}

class MockTextNode {
  constructor(text) {
    this.nodeType = 3;
    this.textContent = String(text);
    this.parentNode = null;
  }
}

class MockEvent {
  constructor(type, opts = {}) {
    this.type = type;
    this.bubbles = Boolean(opts.bubbles);
    this.cancelable = Boolean(opts.cancelable);
    this.target = null;
    this.currentTarget = null;
    this.defaultPrevented = false;
    this._immediateStopped = false;
    for (const [k, v] of Object.entries(opts)) {
      if (!(k in this)) this[k] = v;
    }
  }
  preventDefault() {
    this.defaultPrevented = true;
  }
  stopPropagation() {}
  stopImmediatePropagation() {
    this._immediateStopped = true;
  }
}

class MockMouseEvent extends MockEvent {}
class MockKeyboardEvent extends MockEvent {}
class MockInputEvent extends MockEvent {}

class MockMutationObserver {
  constructor(cb) {
    this._cb = cb;
    this._target = null;
    this._options = null;
    this._connected = false;
  }
  observe(target, options) {
    this._target = target;
    this._options = options || {};
    this._connected = true;
  }
  disconnect() {
    this._connected = false;
    this._target = null;
  }
  takeRecords() {
    return [];
  }
  /** 测试辅助：手动触发一次回调 */
  _flush(records) {
    if (this._connected && typeof this._cb === "function") {
      this._cb(records || [], this);
    }
  }
}

// ---------------- 选择器引擎 ----------------

const _selectorCache = new Map();

function unquote(s) {
  if (s === undefined || s === null) return s;
  const t = String(s).trim();
  if (
    (t.startsWith("'") && t.endsWith("'")) ||
    (t.startsWith('"') && t.endsWith('"'))
  ) {
    return t.slice(1, -1);
  }
  return t;
}

function parseCompound(str) {
  const c = { tag: null, id: null, classes: [], attrs: [], pseudos: [] };
  let i = 0;
  while (i < str.length) {
    const ch = str[i];
    if (ch === "*") {
      c.tag = "*";
      i++;
    } else if (ch === "#") {
      let j = ++i;
      while (j < str.length && /[\w-]/.test(str[j])) j++;
      c.id = str.slice(i, j);
      i = j;
    } else if (ch === ".") {
      let j = ++i;
      while (j < str.length && /[\w-]/.test(str[j])) j++;
      c.classes.push(str.slice(i, j));
      i = j;
    } else if (ch === "[") {
      const end = str.indexOf("]", i);
      const inner = end === -1 ? str.slice(i + 1) : str.slice(i + 1, end);
      i = end === -1 ? str.length : end + 1;
      const m = inner.match(/^\s*([^\s~^$*|=]+)\s*(?:([~^$*|]?=)\s*(.*?)\s*)?$/);
      if (m) {
        c.attrs.push({
          name: m[1],
          op: m[2] || null,
          value: m[3] !== undefined ? unquote(m[3]) : null,
        });
      }
    } else if (ch === ":") {
      let j = ++i;
      while (j < str.length && /[\w-]/.test(str[j])) j++;
      const name = str.slice(i, j);
      i = j;
      let arg = null;
      if (str[i] === "(") {
        const end = str.indexOf(")", i);
        arg = str.slice(i + 1, end === -1 ? str.length : end);
        i = end === -1 ? str.length : end + 1;
      }
      c.pseudos.push({ name, arg });
    } else {
      let j = i;
      while (j < str.length && /[\w-]/.test(str[j])) j++;
      if (j === i) {
        i++;
        continue;
      }
      c.tag = str.slice(i, j).toLowerCase();
      i = j;
    }
  }
  return c;
}

function parseSelectorList(selector) {
  const key = String(selector);
  if (_selectorCache.has(key)) return _selectorCache.get(key);
  const parts = [];
  let cur = "";
  let quote = null;
  for (const ch of key) {
    if (quote) {
      cur += ch;
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      cur += ch;
      continue;
    }
    if (ch === ",") {
      if (cur.trim()) parts.push(cur.trim());
      cur = "";
      continue;
    }
    cur += ch;
  }
  if (cur.trim()) parts.push(cur.trim());
  const chains = parts
    .map((p) => p.split(/\s+/).filter(Boolean).map(parseCompound))
    .filter((chain) => chain.length > 0);
  _selectorCache.set(key, chains);
  return chains;
}

function matchCompound(el, c) {
  if (c.tag && c.tag !== "*" && el.tagName.toLowerCase() !== c.tag) return false;
  if (c.id && el.id !== c.id) return false;
  for (const cls of c.classes) {
    if (!el.classList.contains(cls)) return false;
  }
  for (const a of c.attrs) {
    if (!el.hasAttribute(a.name)) return false;
    if (a.op === null) continue;
    const v = el.getAttribute(a.name) || "";
    if (a.op === "=") {
      if (v !== a.value) return false;
    } else if (a.op === "*=") {
      if (!v.includes(a.value)) return false;
    } else if (a.op === "^=") {
      if (!v.startsWith(a.value)) return false;
    } else if (a.op === "$=") {
      if (!v.endsWith(a.value)) return false;
    } else if (a.op === "~=") {
      if (!v.split(/\s+/).includes(a.value)) return false;
    }
  }
  for (const p of c.pseudos) {
    const parent = el.parentElement;
    if (p.name === "first-child") {
      if (!parent || parent.children[0] !== el) return false;
    } else if (p.name === "last-child") {
      if (!parent || parent.children[parent.children.length - 1] !== el)
        return false;
    } else if (p.name === "nth-child") {
      if (!parent) return false;
      const idx = parent.children.indexOf(el) + 1;
      if (idx !== parseInt(p.arg, 10)) return false;
    } else {
      return false;
    }
  }
  return true;
}

function matchChainFrom(el, comps) {
  if (!matchCompound(el, comps[comps.length - 1])) return false;
  return matchAncestors(el.parentElement, comps, comps.length - 2);
}

function matchAncestors(startEl, comps, idx) {
  if (idx < 0) return true;
  let n = startEl;
  while (n) {
    if (matchCompound(n, comps[idx]) && matchAncestors(n.parentElement, comps, idx - 1)) {
      return true;
    }
    n = n.parentElement;
  }
  return false;
}

function matchesAnyChain(el, chains) {
  for (const chain of chains) {
    if (matchChainFrom(el, chain)) return true;
  }
  return false;
}

function parseInlineStyle(cssText) {
  const out = {};
  if (!cssText) return out;
  for (const decl of String(cssText).split(";")) {
    const idx = decl.indexOf(":");
    if (idx <= 0) continue;
    const name = decl.slice(0, idx).trim();
    const value = decl.slice(idx + 1).trim();
    if (name) out[name] = value;
  }
  return out;
}

class MockElement {
  constructor(tagName, attrs = {}) {
    this.nodeType = 1;
    this.tagName = String(tagName || "div").toUpperCase();
    this._attrs = {};
    this.parentNode = null;
    this.childNodes = [];
    this._style = { cssText: "" };
    this._listeners = new Map();
    this._rect = null;
    this.disabled = false;
    this.value = "";
    this.files = null;
    this.scrollTop = 0;
    this.scrollHeight = 0;
    this.clientHeight = 0;
    this.checked = false;

    for (const [k, v] of Object.entries(attrs || {})) {
      if (v === undefined || v === null) continue;
      if (k === "style") {
        this._style.cssText = String(v);
        Object.assign(this._style, parseInlineStyle(String(v)));
      } else if (k === "class") {
        this._attrs.class = String(v);
      } else {
        this.setAttribute(k, v);
      }
    }
  }

  get id() {
    return this._attrs.id || "";
  }
  set id(v) {
    this.setAttribute("id", v);
  }
  get className() {
    return this._attrs.class || "";
  }
  set className(v) {
    this.setAttribute("class", String(v));
  }
  get classList() {
    const self = this;
    const classes = () =>
      String(self._attrs.class || "")
        .split(/\s+/)
        .filter(Boolean);
    return {
      contains: (c) => classes().includes(c),
      add: (...cs) => {
        const s = new Set(classes());
        cs.forEach((c) => s.add(c));
        self.setAttribute("class", Array.from(s).join(" "));
      },
      remove: (...cs) => {
        const s = new Set(classes());
        cs.forEach((c) => s.delete(c));
        self.setAttribute("class", Array.from(s).join(" "));
      },
      toggle: (c, force) => {
        const s = new Set(classes());
        const has = s.has(c);
        const next = force === undefined ? !has : Boolean(force);
        if (next) s.add(c);
        else s.delete(c);
        self.setAttribute("class", Array.from(s).join(" "));
        return next;
      },
    };
  }
  get style() {
    return this._style;
  }
  get dataset() {
    const d = {};
    for (const [k, v] of Object.entries(this._attrs)) {
      if (k.startsWith("data-")) {
        const camel = k
          .slice(5)
          .replace(/-([a-z])/g, (_, c) => c.toUpperCase());
        d[camel] = v;
      }
    }
    return d;
  }
  get parentElement() {
    return this.parentNode && this.parentNode.nodeType === 1
      ? this.parentNode
      : null;
  }
  get isConnected() {
    let n = this;
    while (n && n.parentNode) n = n.parentNode;
    return Boolean(n && n.__isMockDocumentRoot);
  }
  get children() {
    return this.childNodes.filter((n) => n.nodeType === 1);
  }
  get firstChild() {
    return this.childNodes[0] || null;
  }
  get lastChild() {
    return this.childNodes[this.childNodes.length - 1] || null;
  }
  get firstElementChild() {
    return this.children[0] || null;
  }
  get lastElementChild() {
    const c = this.children;
    return c[c.length - 1] || null;
  }
  get nextSibling() {
    if (!this.parentNode) return null;
    const i = this.parentNode.childNodes.indexOf(this);
    return this.parentNode.childNodes[i + 1] || null;
  }
  get previousSibling() {
    if (!this.parentNode) return null;
    const i = this.parentNode.childNodes.indexOf(this);
    return i > 0 ? this.parentNode.childNodes[i - 1] : null;
  }
  get offsetParent() {
    if (!this.isConnected) return null;
    return this.parentElement || null;
  }

  getAttribute(name) {
    return Object.prototype.hasOwnProperty.call(this._attrs, name)
      ? this._attrs[name]
      : null;
  }
  setAttribute(name, value) {
    this._attrs[name] = String(value);
  }
  removeAttribute(name) {
    delete this._attrs[name];
  }
  hasAttribute(name) {
    return Object.prototype.hasOwnProperty.call(this._attrs, name);
  }

  get textContent() {
    return this.childNodes.map((n) => n.textContent).join("");
  }
  set textContent(v) {
    for (const c of this.childNodes) c.parentNode = null;
    this.childNodes = [];
    if (v !== "" && v !== null && v !== undefined) {
      const t = new MockTextNode(String(v));
      t.parentNode = this;
      this.childNodes.push(t);
    }
  }
  get innerHTML() {
    return this.textContent;
  }
  set innerHTML(v) {
    // 测试路径只使用 innerHTML = "" 清空；非空内容按纯文本兜底
    this.textContent = String(v);
  }

  appendChild(node) {
    if (!node) return node;
    if (node.parentNode) node.parentNode.removeChild(node);
    node.parentNode = this;
    this.childNodes.push(node);
    return node;
  }
  append(...nodes) {
    for (const n of nodes) this.appendChild(n);
  }
  insertBefore(node, ref) {
    if (!ref) return this.appendChild(node);
    const i = this.childNodes.indexOf(ref);
    if (i === -1) return this.appendChild(node);
    if (node.parentNode) node.parentNode.removeChild(node);
    node.parentNode = this;
    this.childNodes.splice(i, 0, node);
    return node;
  }
  removeChild(node) {
    const i = this.childNodes.indexOf(node);
    if (i !== -1) {
      this.childNodes.splice(i, 1);
      node.parentNode = null;
    }
    return node;
  }
  remove() {
    if (this.parentNode) this.parentNode.removeChild(this);
  }
  contains(el) {
    let n = el;
    while (n) {
      if (n === this) return true;
      n = n.parentNode;
    }
    return false;
  }

  matches(selector) {
    return matchesAnyChain(this, parseSelectorList(selector));
  }
  closest(selector) {
    const chains = parseSelectorList(selector);
    let n = this;
    while (n && n.nodeType === 1) {
      if (matchesAnyChain(n, chains)) return n;
      n = n.parentElement;
    }
    return null;
  }
  querySelectorAll(selector) {
    const chains = parseSelectorList(selector);
    const out = [];
    const visit = (node) => {
      for (const child of node.childNodes) {
        if (child.nodeType !== 1) continue;
        if (matchesAnyChain(child, chains)) out.push(child);
        visit(child);
      }
    };
    visit(this);
    return out;
  }
  querySelector(selector) {
    return this.querySelectorAll(selector)[0] || null;
  }

  addEventListener(type, fn) {
    if (!this._listeners.has(type)) this._listeners.set(type, []);
    this._listeners.get(type).push(fn);
  }
  removeEventListener(type, fn) {
    const ls = this._listeners.get(type);
    if (!ls) return;
    const i = ls.indexOf(fn);
    if (i !== -1) ls.splice(i, 1);
  }
  dispatchEvent(evt) {
    if (!evt.target) evt.target = this;
    const path = [];
    let n = this;
    while (n) {
      path.push(n);
      n = n.parentNode;
    }
    for (const node of path) {
      evt.currentTarget = node;
      const ls = node._listeners && node._listeners.get(evt.type);
      if (ls) {
        for (const fn of Array.from(ls)) {
          try {
            fn.call(node, evt);
          } catch (e) {
            if (process.env.BOSS_TEST_STRICT_EVENTS) throw e;
          }
        }
      }
      if (evt._immediateStopped) break;
      if (!evt.bubbles) break;
    }
    return !evt.defaultPrevented;
  }
  click() {
    return this.dispatchEvent(
      new MockMouseEvent("click", { bubbles: true, cancelable: true })
    );
  }
  focus() {
    if (this._mockDocument) this._mockDocument.activeElement = this;
  }
  blur() {
    if (this._mockDocument && this._mockDocument.activeElement === this) {
      this._mockDocument.activeElement = null;
    }
  }
  getBoundingClientRect() {
    if (this._rect) return { ...this._rect };
    return {
      x: 0,
      y: 0,
      left: 0,
      top: 0,
      right: 100,
      bottom: 20,
      width: 100,
      height: 20,
    };
  }
  scrollIntoView() {}
}

class MockDocument {
  constructor() {
    this.nodeType = 9;
    this.__isMockDocumentRoot = true;
    this._listeners = new Map();
    this.activeElement = null;
    this.documentElement = new MockElement("html");
    this.documentElement.parentNode = this;
    this.head = new MockElement("head");
    this.head.parentNode = this.documentElement;
    this.body = new MockElement("body");
    this.body.parentNode = this.documentElement;
    this.documentElement.childNodes.push(this.head, this.body);
    this.body._mockDocumentBody = this.body;
    this.readyState = "complete";
    this._wire(this.documentElement);
  }
  _wire(root) {
    const visit = (node) => {
      if (node.nodeType !== 1) return;
      node._mockDocument = this;
      for (const c of node.childNodes) visit(c);
    };
    visit(root);
  }
  createElement(tag) {
    const el = new MockElement(tag);
    el._mockDocument = this;
    return el;
  }
  createTextNode(text) {
    return new MockTextNode(text);
  }
  get defaultView() {
    return this._window || null;
  }
  set defaultView(w) {
    this._window = w;
  }
  querySelectorAll(selector) {
    const chains = parseSelectorList(selector);
    const out = [];
    const visit = (node) => {
      for (const child of node.childNodes) {
        if (child.nodeType !== 1) continue;
        if (matchesAnyChain(child, chains)) out.push(child);
        visit(child);
      }
    };
    visit(this.documentElement);
    return out;
  }
  querySelector(selector) {
    return this.querySelectorAll(selector)[0] || null;
  }
  getElementById(id) {
    return this.querySelectorAll('[id="' + String(id).replace(/"/g, "") + '"]')[0] || null;
  }
  addEventListener(type, fn) {
    if (!this._listeners.has(type)) this._listeners.set(type, []);
    this._listeners.get(type).push(fn);
  }
  removeEventListener(type, fn) {
    const ls = this._listeners.get(type);
    if (!ls) return;
    const i = ls.indexOf(fn);
    if (i !== -1) ls.splice(i, 1);
  }
  dispatchEvent(evt) {
    if (!evt.target) evt.target = this;
    evt.currentTarget = this;
    const ls = this._listeners.get(evt.type);
    if (ls) {
      for (const fn of Array.from(ls)) fn.call(this, evt);
    }
    return !evt.defaultPrevented;
  }
  execCommand(cmd, _ui, value) {
    if (cmd === "insertText" && this.activeElement) {
      const t = this.activeElement;
      t.textContent = (t.textContent || "") + String(value);
      return true;
    }
    return false;
  }
}

function createComputedStyleMock(el) {
  const s = (el && el._style) || {};
  const read = (prop) => {
    if (s[prop] !== undefined && s[prop] !== "") return String(s[prop]);
    return "";
  };
  return {
    display: read("display") || "block",
    visibility: read("visibility") || "visible",
    opacity: read("opacity") || "1",
    position: read("position") || "static",
    getPropertyValue: (prop) => read(prop),
  };
}

function createCryptoJSMock() {
  const CIPHER_PREFIX = "U2Fv";
  return {
    AES: {
      encrypt(plain, _key) {
        const body = Buffer.from(String(plain), "utf8").toString("base64");
        const cipher = CIPHER_PREFIX + body;
        return { toString: () => cipher, ciphertext: { toString: () => body } };
      },
      decrypt(cipher, _key) {
        const s = String(cipher);
        const body = s.startsWith(CIPHER_PREFIX)
          ? s.slice(CIPHER_PREFIX.length)
          : s;
        let text = "";
        try {
          text = Buffer.from(body, "base64").toString("utf8");
        } catch (_) {
          text = "";
        }
        return {
          // Boss_helper 调用形式：bytes.toString(CryptoJS.enc.Utf8)
          toString() {
            return text;
          },
        };
      },
    },
    enc: {
      Utf8: { toString: () => "utf8", Utf8Name: "utf8" },
      Base64: { toString: () => "base64" },
    },
  };
}

/**
 * 创建完整测试环境（含 BOSS 聊天页模拟器）。
 * @returns {object} env
 */
function createChatEnv({ pathname = "/web/user/chat" } = {}) {
  const env = {
    storage: new LocalStorageMock(),
    chats: new Map(),
    activeUid: null,
    sentTexts: [],
    clickLog: [],
    resumeSends: 0,
    cardClicks: [],
    resumes: [{ name: "张三_前端_简历.pdf" }],
    afterSend: null,
  };

  const documentMock = new MockDocument();
  env.document = documentMock;

  const locationMock = {
    href: "https://www.zhipin.com" + pathname,
    pathname,
    protocol: "https:",
    host: "www.zhipin.com",
    hostname: "www.zhipin.com",
    search: "",
    hash: "",
    origin: "https://www.zhipin.com",
  };
  env.location = locationMock;

  const windowMock = {
    localStorage: env.storage,
    document: documentMock,
    location: locationMock,
    getComputedStyle: createComputedStyleMock,
    MutationObserver: MockMutationObserver,
    Event: MockEvent,
    MouseEvent: MockMouseEvent,
    KeyboardEvent: MockKeyboardEvent,
    InputEvent: MockInputEvent,
    addEventListener(type, fn) {
      if (!windowMock._ls) windowMock._ls = new Map();
      if (!windowMock._ls.has(type)) windowMock._ls.set(type, []);
      windowMock._ls.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      const ls = windowMock._ls && windowMock._ls.get(type);
      if (!ls) return;
      const i = ls.indexOf(fn);
      if (i !== -1) ls.splice(i, 1);
    },
    dispatchEvent(evt) {
      const ls = windowMock._ls && windowMock._ls.get(evt.type);
      if (ls) for (const fn of Array.from(ls)) fn(evt);
      return true;
    },
    scrollTo() {},
    open() {
      return null;
    },
  };
  documentMock.defaultView = windowMock;
  env.window = windowMock;

  const computedStyle = createComputedStyleMock;
  env.getComputedStyle = computedStyle;

  // ---------------- 聊天页模拟器 ----------------

  const el = (tag, attrs, parent) => {
    const e = new MockElement(tag, attrs);
    e._mockDocument = documentMock;
    if (parent) parent.appendChild(e);
    return e;
  };
  env._el = el;

  function computePreview(chat) {
    const texts = (chat.messages || [])
      .filter((m) => m.side !== "system")
      .map((m) => (m.cardText ? m.cardText : m.text || ""));
    return texts.length ? texts[texts.length - 1] : "";
  }

  function buildMessageLi(chat, msg) {
    const li = el("li");
    if (msg.side === "system") {
      li.setAttribute("class", "message-item item-system");
      li.textContent = msg.text || "";
      return li;
    }
    li.setAttribute("class", "message-item item-" + msg.side);
    if (msg.cardText) {
      const wrap = el("div", { class: "message-card-wrap" }, li);
      const t = el("span", { class: "card-text" }, wrap);
      t.textContent = msg.cardText;
      if (msg.side === "friend" && msg.agreeText) {
        const btn = el("button", { class: "card-btn" }, wrap);
        btn.textContent = msg.agreeText;
        btn.addEventListener("click", () => {
          if (btn.classList.contains("disabled")) return;
          env.cardClicks.push({ uid: chat.uid, cardText: msg.cardText });
          btn.classList.add("disabled");
          if (/简历|附件/.test(msg.cardText)) {
            appendMyselfMessage(chat, {
              cardText: "附件简历已发送：" + (chat.jobTitle || "简历"),
            });
          } else {
            appendMyselfMessage(chat, { text: "好的，我们交换联系方式吧" });
          }
        });
      }
      return li;
    }
    const textDiv = el("div", { class: "text" }, li);
    const span = el("span", {}, textDiv);
    span.textContent = msg.text || "";
    return li;
  }

  function appendMyselfMessage(chat, msg) {
    msg.side = "myself";
    chat.messages.push(msg);
    if (env.activeUid === chat.uid && env._imList && env._imList.isConnected) {
      env._imList.appendChild(buildMessageLi(chat, msg));
    }
  }
  env.appendMyselfMessage = appendMyselfMessage;

  function appendFriendMessage(uid, text) {
    const chat = env.chats.get(uid);
    if (!chat) return;
    const msg = { side: "friend", text };
    chat.messages.push(msg);
    if (env.activeUid === uid && env._imList && env._imList.isConnected) {
      env._imList.appendChild(buildMessageLi(chat, msg));
    }
    env.setLastMsg(uid, text);
  }
  env.appendFriendMessage = appendFriendMessage;

  env.setLastMsg = (uid, text) => {
    const li = env._liByUid && env._liByUid.get(uid);
    if (!li) return;
    const preview = li.querySelector(".last-msg-text");
    if (preview) preview.textContent = text;
    const chat = env.chats.get(uid);
    if (chat) chat._previewText = text;
  };

  env.setUnread = (uid, n) => {
    const chat = env.chats.get(uid);
    if (!chat) return;
    chat.unread = n;
    const li = env._liByUid && env._liByUid.get(uid);
    if (!li) return;
    const figure = li.querySelector(".figure");
    if (!figure) return;
    let badge = env._badgeByUid.get(uid);
    if (n > 0) {
      if (!badge || !badge.parentNode) {
        badge = el("span", { class: "badge" }, figure);
        env._badgeByUid.set(uid, badge);
      }
      badge.textContent = String(n);
    } else if (badge && badge.parentNode) {
      badge.parentNode.removeChild(badge);
    }
  };

  function attachEditor(editor) {
    const input = el("div", { id: "chat-input" }, editor);
    input.setAttribute("contenteditable", "true");
    const sendBtn = el("button", { class: "btn-send" }, editor);
    sendBtn.textContent = "发送";

    const doSend = () => {
      const text = String(input.textContent || "").trim();
      if (!text) return;
      const chat = env.chats.get(env.activeUid);
      if (!chat) return;
      appendMyselfMessage(chat, { text });
      env.sentTexts.push({ uid: chat.uid, text });
      env.clickLog.push({ uid: chat.uid, type: "send_text" });
      input.textContent = "";
      if (env.afterSend) {
        const f = env.afterSend;
        env.afterSend = null;
        try {
          f();
        } catch (_) {}
      }
    };
    sendBtn.addEventListener("click", doSend);
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") doSend();
    });
    env._input = input;
    env._sendBtn = sendBtn;
  }

  env.ensureEditor = () => {
    let editor = env.document.querySelector(".chat-editor");
    if (!editor) {
      editor = el("div", { class: "chat-editor" }, env.document.body);
    }
    if (editor.querySelector("#chat-input")) return;
    editor.innerHTML = "";
    attachEditor(editor);
  };

  function buildListItem(chat, ul, activeUid) {
    const li = el("li", { role: "listitem" }, ul);
    li.setAttribute("data-uid", chat.uid);
    const content = el("div", { class: "friend-content-warp" }, li);
    const figure = el("div", { class: "figure" }, content);
    if (Number(chat.unread) > 0) {
      const badge = el("span", { class: "badge" }, figure);
      badge.textContent = String(chat.unread);
      env._badgeByUid.set(chat.uid, badge);
    }
    const nameBox = el("div", { class: "name-box" }, content);
    const n1 = el("span", {}, nameBox);
    n1.textContent = chat.hrName || "";
    const n2 = el("span", {}, nameBox);
    n2.textContent = chat.company || "";
    const pos = el("div", { class: "position-name" }, content);
    pos.textContent = chat.jobTitle || "";
    const last = el("div", { class: "last-msg-text" }, content);
    last.textContent = chat._previewText !== undefined ? chat._previewText : computePreview(chat);

    const clickTarget = content;
    clickTarget.addEventListener("click", () => {
      env.clickLog.push({ uid: chat.uid, type: "open_chat" });
      env.openChat(chat.uid);
    });

    if (chat.uid === activeUid) li.classList.add("selected");
    env._liByUid.set(chat.uid, li);
    return li;
  }

  env.openChat = (uid) => {
    const chat = env.chats.get(uid);
    if (!chat) return;
    env.activeUid = uid;
    chat.unread = 0;
    for (const [uid2, liEl] of env._liByUid) {
      liEl.classList.toggle("selected", uid2 === uid);
    }
    const badge = env._badgeByUid.get(uid);
    if (badge && badge.parentNode) badge.parentNode.removeChild(badge);
    env._header.name.textContent = chat.hrName || "";
    env._header.company.textContent =
      chat.headerCompany !== undefined
        ? chat.headerCompany
        : String(chat.company || "").split("·")[0].trim();
    env._header.job.textContent = chat.jobTitle || "";
    env._header.salary.textContent = chat.salary || "";
    env._imList.textContent = "";
    for (const m of chat.messages) {
      env._imList.appendChild(buildMessageLi(chat, m));
    }
  };

  env.buildChatPage = (activeUid) => {
    const doc = env.document;
    doc.body.textContent = "";
    env._liByUid = new Map();
    env._badgeByUid = new Map();

    const logPanel = el("div", { id: "pro-log" }, doc.body);

    const scrollBox = el("div", { class: "user-list-content" }, doc.body);
    scrollBox.scrollHeight = 2000;
    scrollBox.clientHeight = 2000;
    const ul = el("ul", { role: "group" }, scrollBox);
    for (const chat of env.chats.values()) {
      buildListItem(chat, ul, activeUid);
    }

    const conv = el("div", { class: "chat-conversation" }, doc.body);
    const baseInfo = el("div", { class: "base-info" }, conv);
    const header = {
      name: el("span", { class: "name" }, baseInfo),
      company: el("span", { class: "company" }, baseInfo),
      job: el("div", { class: "position-name" }, conv),
      salary: el("div", { class: "salary" }, conv),
    };
    env._header = header;

    const toolbar = el("div", { class: "chat-toolbar" }, conv);
    const resumeBtn = el("span", { class: "toolbar-btn" }, toolbar);
    resumeBtn.textContent = "发简历";
    resumeBtn.addEventListener("click", () => {
      env.clickLog.push({ uid: env.activeUid, type: "resume_btn" });
      if (doc.querySelector(".panel-resume")) return;
      const dlg = el("div", { class: "panel-resume" }, doc.body);
      const list = el("ul", { class: "resume-list" }, dlg);
      const confirmBtn = el(
        "button",
        { class: "btn-v2 btn-sure-v2 btn-confirm" },
        dlg
      );
      confirmBtn.textContent = "发送";
      confirmBtn.classList.add("disabled");
      let selected = null;
      for (const r of env.resumes) {
        const li = el("li", { class: "list-item" }, list);
        const nm = el("div", { class: "resume-name" }, li);
        nm.textContent = r.name;
        li.addEventListener("click", () => {
          for (const c of list.children) c.classList.remove("selected");
          li.classList.add("selected");
          selected = r.name;
          confirmBtn.classList.remove("disabled");
        });
      }
      confirmBtn.addEventListener("click", () => {
        if (confirmBtn.classList.contains("disabled")) return;
        const chat = env.chats.get(env.activeUid);
        if (!chat) return;
        appendMyselfMessage(chat, { cardText: "我的附件简历：" + selected });
        env.resumeSends += 1;
        env.clickLog.push({ uid: env.activeUid, type: "resume_confirm" });
        if (dlg.parentNode) dlg.parentNode.removeChild(dlg);
      });
    });

    const msgWrap = el("div", { class: "chat-message" }, doc.body);
    const imList = el("ul", { class: "im-list" }, msgWrap);
    env._imList = imList;

    const editor = el("div", { class: "chat-editor" }, doc.body);
    attachEditor(editor);

    env._logPanel = logPanel;
    if (activeUid && env.chats.has(activeUid)) {
      env.openChat(activeUid);
    }
  };

  env.getLogs = () => {
    if (!env._logPanel) return [];
    return env._logPanel.children.map((c) => c.textContent);
  };

  env.getSentTexts = (uid) => env.sentTexts.filter((t) => !uid || t.uid === uid).map((t) => t.text);
  env.getClicks = (uid, type) =>
    env.clickLog.filter((c) => (!uid || c.uid === uid) && (!type || c.type === type));

  // 初始页面骨架（测试里再通过 resetChatWorld 填充会话）
  documentMock.body.textContent = "";
  env._liByUid = new Map();
  env._badgeByUid = new Map();

  return env;
}

function installGlobals(env) {
  const g = globalThis;
  const crypto = createCryptoJSMock();

  g.localStorage = env.storage;
  g.document = env.document;
  g.window = env.window;
  g.location = env.location;
  g.history = {
    state: null,
    pushState() {},
    replaceState() {},
    back() {},
    forward() {},
    go() {},
  };
  g.MutationObserver = MockMutationObserver;
  g.Event = MockEvent;
  g.MouseEvent = MockMouseEvent;
  g.KeyboardEvent = MockKeyboardEvent;
  g.InputEvent = MockInputEvent;
  g.File = class MockFile {
    constructor(parts, name, opts) {
      this.name = String(name || "file");
      this.type = (opts && opts.type) || "";
      this.size = 0;
      this.lastModified = Date.now();
      this.parts = parts || [];
    }
  };
  g.Blob = class MockBlob {
    constructor(parts, opts) {
      this.parts = parts || [];
      this.type = (opts && opts.type) || "";
    }
  };
  g.DataTransfer = class MockDataTransfer {
    constructor() {
      this.items = { add() {} };
      this.files = [];
    }
  };
  g.GM_xmlhttpRequest = () => {
    throw new Error("GM_xmlhttpRequest 不应在测试中被调用");
  };
  g.CryptoJS = crypto;
  g.requestAnimationFrame = (cb) => setTimeout(() => cb(Date.now()), 0);
  g.getComputedStyle = createComputedStyleMock;
  if (!g.navigator) {
    g.navigator = { userAgent: "boss-helper-node-test" };
  }
  return env;
}

module.exports = {
  LocalStorageMock,
  MockTextNode,
  MockEvent,
  MockMouseEvent,
  MockKeyboardEvent,
  MockInputEvent,
  MockMutationObserver,
  MockElement,
  MockDocument,
  createChatEnv,
  installGlobals,
  createComputedStyleMock,
  createCryptoJSMock,
};
