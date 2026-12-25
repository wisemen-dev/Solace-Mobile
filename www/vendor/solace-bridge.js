(() => {
  var __create = Object.create;
  var __defProp = Object.defineProperty;
  var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
  var __getOwnPropNames = Object.getOwnPropertyNames;
  var __getProtoOf = Object.getPrototypeOf;
  var __hasOwnProp = Object.prototype.hasOwnProperty;
  var __esm = (fn, res) => function __init() {
    return fn && (res = (0, fn[__getOwnPropNames(fn)[0]])(fn = 0)), res;
  };
  var __commonJS = (cb, mod) => function __require() {
    return mod || (0, cb[__getOwnPropNames(cb)[0]])((mod = { exports: {} }).exports, mod), mod.exports;
  };
  var __export = (target, all) => {
    for (var name in all)
      __defProp(target, name, { get: all[name], enumerable: true });
  };
  var __copyProps = (to, from, except, desc) => {
    if (from && typeof from === "object" || typeof from === "function") {
      for (let key of __getOwnPropNames(from))
        if (!__hasOwnProp.call(to, key) && key !== except)
          __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
    }
    return to;
  };
  var __toESM = (mod, isNodeMode, target) => (target = mod != null ? __create(__getProtoOf(mod)) : {}, __copyProps(
    // If the importer is in node compatibility mode or this is not an ESM
    // file that has been converted to a CommonJS file using a Babel-
    // compatible transform (i.e. "__esModule" has not been set), then set
    // "default" to the CommonJS "module.exports" for node compatibility.
    isNodeMode || !mod || !mod.__esModule ? __defProp(target, "default", { value: mod, enumerable: true }) : target,
    mod
  ));

  // node_modules/@capacitor/core/dist/index.js
  var ExceptionCode, CapacitorException, getPlatformId, createCapacitor, initCapacitorGlobal, Capacitor, registerPlugin, WebPlugin, encode, decode, CapacitorCookiesPluginWeb, CapacitorCookies, readBlobAsBase64, normalizeHttpHeaders, buildUrlParams, buildRequestInit, CapacitorHttpPluginWeb, CapacitorHttp;
  var init_dist = __esm({
    "node_modules/@capacitor/core/dist/index.js"() {
      /*! Capacitor: https://capacitorjs.com/ - MIT License */
      (function(ExceptionCode2) {
        ExceptionCode2["Unimplemented"] = "UNIMPLEMENTED";
        ExceptionCode2["Unavailable"] = "UNAVAILABLE";
      })(ExceptionCode || (ExceptionCode = {}));
      CapacitorException = class extends Error {
        constructor(message, code, data) {
          super(message);
          this.message = message;
          this.code = code;
          this.data = data;
        }
      };
      getPlatformId = (win) => {
        var _a, _b;
        if (win === null || win === void 0 ? void 0 : win.androidBridge) {
          return "android";
        } else if ((_b = (_a = win === null || win === void 0 ? void 0 : win.webkit) === null || _a === void 0 ? void 0 : _a.messageHandlers) === null || _b === void 0 ? void 0 : _b.bridge) {
          return "ios";
        } else {
          return "web";
        }
      };
      createCapacitor = (win) => {
        const capCustomPlatform = win.CapacitorCustomPlatform || null;
        const cap = win.Capacitor || {};
        const Plugins = cap.Plugins = cap.Plugins || {};
        const getPlatform = () => {
          return capCustomPlatform !== null ? capCustomPlatform.name : getPlatformId(win);
        };
        const isNativePlatform = () => getPlatform() !== "web";
        const isPluginAvailable = (pluginName) => {
          const plugin = registeredPlugins.get(pluginName);
          if (plugin === null || plugin === void 0 ? void 0 : plugin.platforms.has(getPlatform())) {
            return true;
          }
          if (getPluginHeader(pluginName)) {
            return true;
          }
          return false;
        };
        const getPluginHeader = (pluginName) => {
          var _a;
          return (_a = cap.PluginHeaders) === null || _a === void 0 ? void 0 : _a.find((h) => h.name === pluginName);
        };
        const handleError = (err) => win.console.error(err);
        const registeredPlugins = /* @__PURE__ */ new Map();
        const registerPlugin2 = (pluginName, jsImplementations = {}) => {
          const registeredPlugin = registeredPlugins.get(pluginName);
          if (registeredPlugin) {
            console.warn(`Capacitor plugin "${pluginName}" already registered. Cannot register plugins twice.`);
            return registeredPlugin.proxy;
          }
          const platform = getPlatform();
          const pluginHeader = getPluginHeader(pluginName);
          let jsImplementation;
          const loadPluginImplementation = async () => {
            if (!jsImplementation && platform in jsImplementations) {
              jsImplementation = typeof jsImplementations[platform] === "function" ? jsImplementation = await jsImplementations[platform]() : jsImplementation = jsImplementations[platform];
            } else if (capCustomPlatform !== null && !jsImplementation && "web" in jsImplementations) {
              jsImplementation = typeof jsImplementations["web"] === "function" ? jsImplementation = await jsImplementations["web"]() : jsImplementation = jsImplementations["web"];
            }
            return jsImplementation;
          };
          const createPluginMethod = (impl, prop) => {
            var _a, _b;
            if (pluginHeader) {
              const methodHeader = pluginHeader === null || pluginHeader === void 0 ? void 0 : pluginHeader.methods.find((m) => prop === m.name);
              if (methodHeader) {
                if (methodHeader.rtype === "promise") {
                  return (options) => cap.nativePromise(pluginName, prop.toString(), options);
                } else {
                  return (options, callback) => cap.nativeCallback(pluginName, prop.toString(), options, callback);
                }
              } else if (impl) {
                return (_a = impl[prop]) === null || _a === void 0 ? void 0 : _a.bind(impl);
              }
            } else if (impl) {
              return (_b = impl[prop]) === null || _b === void 0 ? void 0 : _b.bind(impl);
            } else {
              throw new CapacitorException(`"${pluginName}" plugin is not implemented on ${platform}`, ExceptionCode.Unimplemented);
            }
          };
          const createPluginMethodWrapper = (prop) => {
            let remove;
            const wrapper = (...args) => {
              const p = loadPluginImplementation().then((impl) => {
                const fn = createPluginMethod(impl, prop);
                if (fn) {
                  const p2 = fn(...args);
                  remove = p2 === null || p2 === void 0 ? void 0 : p2.remove;
                  return p2;
                } else {
                  throw new CapacitorException(`"${pluginName}.${prop}()" is not implemented on ${platform}`, ExceptionCode.Unimplemented);
                }
              });
              if (prop === "addListener") {
                p.remove = async () => remove();
              }
              return p;
            };
            wrapper.toString = () => `${prop.toString()}() { [capacitor code] }`;
            Object.defineProperty(wrapper, "name", {
              value: prop,
              writable: false,
              configurable: false
            });
            return wrapper;
          };
          const addListener = createPluginMethodWrapper("addListener");
          const removeListener = createPluginMethodWrapper("removeListener");
          const addListenerNative = (eventName, callback) => {
            const call = addListener({ eventName }, callback);
            const remove = async () => {
              const callbackId = await call;
              removeListener({
                eventName,
                callbackId
              }, callback);
            };
            const p = new Promise((resolve2) => call.then(() => resolve2({ remove })));
            p.remove = async () => {
              console.warn(`Using addListener() without 'await' is deprecated.`);
              await remove();
            };
            return p;
          };
          const proxy = new Proxy({}, {
            get(_, prop) {
              switch (prop) {
                // https://github.com/facebook/react/issues/20030
                case "$$typeof":
                  return void 0;
                case "toJSON":
                  return () => ({});
                case "addListener":
                  return pluginHeader ? addListenerNative : addListener;
                case "removeListener":
                  return removeListener;
                default:
                  return createPluginMethodWrapper(prop);
              }
            }
          });
          Plugins[pluginName] = proxy;
          registeredPlugins.set(pluginName, {
            name: pluginName,
            proxy,
            platforms: /* @__PURE__ */ new Set([...Object.keys(jsImplementations), ...pluginHeader ? [platform] : []])
          });
          return proxy;
        };
        if (!cap.convertFileSrc) {
          cap.convertFileSrc = (filePath) => filePath;
        }
        cap.getPlatform = getPlatform;
        cap.handleError = handleError;
        cap.isNativePlatform = isNativePlatform;
        cap.isPluginAvailable = isPluginAvailable;
        cap.registerPlugin = registerPlugin2;
        cap.Exception = CapacitorException;
        cap.DEBUG = !!cap.DEBUG;
        cap.isLoggingEnabled = !!cap.isLoggingEnabled;
        return cap;
      };
      initCapacitorGlobal = (win) => win.Capacitor = createCapacitor(win);
      Capacitor = /* @__PURE__ */ initCapacitorGlobal(typeof globalThis !== "undefined" ? globalThis : typeof self !== "undefined" ? self : typeof window !== "undefined" ? window : typeof global !== "undefined" ? global : {});
      registerPlugin = Capacitor.registerPlugin;
      WebPlugin = class {
        constructor() {
          this.listeners = {};
          this.retainedEventArguments = {};
          this.windowListeners = {};
        }
        addListener(eventName, listenerFunc) {
          let firstListener = false;
          const listeners = this.listeners[eventName];
          if (!listeners) {
            this.listeners[eventName] = [];
            firstListener = true;
          }
          this.listeners[eventName].push(listenerFunc);
          const windowListener = this.windowListeners[eventName];
          if (windowListener && !windowListener.registered) {
            this.addWindowListener(windowListener);
          }
          if (firstListener) {
            this.sendRetainedArgumentsForEvent(eventName);
          }
          const remove = async () => this.removeListener(eventName, listenerFunc);
          const p = Promise.resolve({ remove });
          return p;
        }
        async removeAllListeners() {
          this.listeners = {};
          for (const listener in this.windowListeners) {
            this.removeWindowListener(this.windowListeners[listener]);
          }
          this.windowListeners = {};
        }
        notifyListeners(eventName, data, retainUntilConsumed) {
          const listeners = this.listeners[eventName];
          if (!listeners) {
            if (retainUntilConsumed) {
              let args = this.retainedEventArguments[eventName];
              if (!args) {
                args = [];
              }
              args.push(data);
              this.retainedEventArguments[eventName] = args;
            }
            return;
          }
          listeners.forEach((listener) => listener(data));
        }
        hasListeners(eventName) {
          var _a;
          return !!((_a = this.listeners[eventName]) === null || _a === void 0 ? void 0 : _a.length);
        }
        registerWindowListener(windowEventName, pluginEventName) {
          this.windowListeners[pluginEventName] = {
            registered: false,
            windowEventName,
            pluginEventName,
            handler: (event) => {
              this.notifyListeners(pluginEventName, event);
            }
          };
        }
        unimplemented(msg = "not implemented") {
          return new Capacitor.Exception(msg, ExceptionCode.Unimplemented);
        }
        unavailable(msg = "not available") {
          return new Capacitor.Exception(msg, ExceptionCode.Unavailable);
        }
        async removeListener(eventName, listenerFunc) {
          const listeners = this.listeners[eventName];
          if (!listeners) {
            return;
          }
          const index = listeners.indexOf(listenerFunc);
          this.listeners[eventName].splice(index, 1);
          if (!this.listeners[eventName].length) {
            this.removeWindowListener(this.windowListeners[eventName]);
          }
        }
        addWindowListener(handle) {
          window.addEventListener(handle.windowEventName, handle.handler);
          handle.registered = true;
        }
        removeWindowListener(handle) {
          if (!handle) {
            return;
          }
          window.removeEventListener(handle.windowEventName, handle.handler);
          handle.registered = false;
        }
        sendRetainedArgumentsForEvent(eventName) {
          const args = this.retainedEventArguments[eventName];
          if (!args) {
            return;
          }
          delete this.retainedEventArguments[eventName];
          args.forEach((arg) => {
            this.notifyListeners(eventName, arg);
          });
        }
      };
      encode = (str) => encodeURIComponent(str).replace(/%(2[346B]|5E|60|7C)/g, decodeURIComponent).replace(/[()]/g, escape);
      decode = (str) => str.replace(/(%[\dA-F]{2})+/gi, decodeURIComponent);
      CapacitorCookiesPluginWeb = class extends WebPlugin {
        async getCookies() {
          const cookies = document.cookie;
          const cookieMap = {};
          cookies.split(";").forEach((cookie) => {
            if (cookie.length <= 0)
              return;
            let [key, value] = cookie.replace(/=/, "CAP_COOKIE").split("CAP_COOKIE");
            key = decode(key).trim();
            value = decode(value).trim();
            cookieMap[key] = value;
          });
          return cookieMap;
        }
        async setCookie(options) {
          try {
            const encodedKey = encode(options.key);
            const encodedValue = encode(options.value);
            const expires = options.expires ? `; expires=${options.expires.replace("expires=", "")}` : "";
            const path = (options.path || "/").replace("path=", "");
            const domain = options.url != null && options.url.length > 0 ? `domain=${options.url}` : "";
            document.cookie = `${encodedKey}=${encodedValue || ""}${expires}; path=${path}; ${domain};`;
          } catch (error) {
            return Promise.reject(error);
          }
        }
        async deleteCookie(options) {
          try {
            document.cookie = `${options.key}=; Max-Age=0`;
          } catch (error) {
            return Promise.reject(error);
          }
        }
        async clearCookies() {
          try {
            const cookies = document.cookie.split(";") || [];
            for (const cookie of cookies) {
              document.cookie = cookie.replace(/^ +/, "").replace(/=.*/, `=;expires=${(/* @__PURE__ */ new Date()).toUTCString()};path=/`);
            }
          } catch (error) {
            return Promise.reject(error);
          }
        }
        async clearAllCookies() {
          try {
            await this.clearCookies();
          } catch (error) {
            return Promise.reject(error);
          }
        }
      };
      CapacitorCookies = registerPlugin("CapacitorCookies", {
        web: () => new CapacitorCookiesPluginWeb()
      });
      readBlobAsBase64 = async (blob) => new Promise((resolve2, reject) => {
        const reader = new FileReader();
        reader.onload = () => {
          const base64String = reader.result;
          resolve2(base64String.indexOf(",") >= 0 ? base64String.split(",")[1] : base64String);
        };
        reader.onerror = (error) => reject(error);
        reader.readAsDataURL(blob);
      });
      normalizeHttpHeaders = (headers = {}) => {
        const originalKeys = Object.keys(headers);
        const loweredKeys = Object.keys(headers).map((k) => k.toLocaleLowerCase());
        const normalized = loweredKeys.reduce((acc, key, index) => {
          acc[key] = headers[originalKeys[index]];
          return acc;
        }, {});
        return normalized;
      };
      buildUrlParams = (params, shouldEncode = true) => {
        if (!params)
          return null;
        const output = Object.entries(params).reduce((accumulator, entry) => {
          const [key, value] = entry;
          let encodedValue;
          let item;
          if (Array.isArray(value)) {
            item = "";
            value.forEach((str) => {
              encodedValue = shouldEncode ? encodeURIComponent(str) : str;
              item += `${key}=${encodedValue}&`;
            });
            item.slice(0, -1);
          } else {
            encodedValue = shouldEncode ? encodeURIComponent(value) : value;
            item = `${key}=${encodedValue}`;
          }
          return `${accumulator}&${item}`;
        }, "");
        return output.substr(1);
      };
      buildRequestInit = (options, extra = {}) => {
        const output = Object.assign({ method: options.method || "GET", headers: options.headers }, extra);
        const headers = normalizeHttpHeaders(options.headers);
        const type = headers["content-type"] || "";
        if (typeof options.data === "string") {
          output.body = options.data;
        } else if (type.includes("application/x-www-form-urlencoded")) {
          const params = new URLSearchParams();
          for (const [key, value] of Object.entries(options.data || {})) {
            params.set(key, value);
          }
          output.body = params.toString();
        } else if (type.includes("multipart/form-data") || options.data instanceof FormData) {
          const form = new FormData();
          if (options.data instanceof FormData) {
            options.data.forEach((value, key) => {
              form.append(key, value);
            });
          } else {
            for (const key of Object.keys(options.data)) {
              form.append(key, options.data[key]);
            }
          }
          output.body = form;
          const headers2 = new Headers(output.headers);
          headers2.delete("content-type");
          output.headers = headers2;
        } else if (type.includes("application/json") || typeof options.data === "object") {
          output.body = JSON.stringify(options.data);
        }
        return output;
      };
      CapacitorHttpPluginWeb = class extends WebPlugin {
        /**
         * Perform an Http request given a set of options
         * @param options Options to build the HTTP request
         */
        async request(options) {
          const requestInit = buildRequestInit(options, options.webFetchExtra);
          const urlParams = buildUrlParams(options.params, options.shouldEncodeUrlParams);
          const url = urlParams ? `${options.url}?${urlParams}` : options.url;
          const response = await fetch(url, requestInit);
          const contentType = response.headers.get("content-type") || "";
          let { responseType = "text" } = response.ok ? options : {};
          if (contentType.includes("application/json")) {
            responseType = "json";
          }
          let data;
          let blob;
          switch (responseType) {
            case "arraybuffer":
            case "blob":
              blob = await response.blob();
              data = await readBlobAsBase64(blob);
              break;
            case "json":
              data = await response.json();
              break;
            case "document":
            case "text":
            default:
              data = await response.text();
          }
          const headers = {};
          response.headers.forEach((value, key) => {
            headers[key] = value;
          });
          return {
            data,
            headers,
            status: response.status,
            url: response.url
          };
        }
        /**
         * Perform an Http GET request given a set of options
         * @param options Options to build the HTTP request
         */
        async get(options) {
          return this.request(Object.assign(Object.assign({}, options), { method: "GET" }));
        }
        /**
         * Perform an Http POST request given a set of options
         * @param options Options to build the HTTP request
         */
        async post(options) {
          return this.request(Object.assign(Object.assign({}, options), { method: "POST" }));
        }
        /**
         * Perform an Http PUT request given a set of options
         * @param options Options to build the HTTP request
         */
        async put(options) {
          return this.request(Object.assign(Object.assign({}, options), { method: "PUT" }));
        }
        /**
         * Perform an Http PATCH request given a set of options
         * @param options Options to build the HTTP request
         */
        async patch(options) {
          return this.request(Object.assign(Object.assign({}, options), { method: "PATCH" }));
        }
        /**
         * Perform an Http DELETE request given a set of options
         * @param options Options to build the HTTP request
         */
        async delete(options) {
          return this.request(Object.assign(Object.assign({}, options), { method: "DELETE" }));
        }
      };
      CapacitorHttp = registerPlugin("CapacitorHttp", {
        web: () => new CapacitorHttpPluginWeb()
      });
    }
  });

  // node_modules/@capacitor/filesystem/dist/esm/definitions.js
  var Directory, Encoding;
  var init_definitions = __esm({
    "node_modules/@capacitor/filesystem/dist/esm/definitions.js"() {
      (function(Directory2) {
        Directory2["Documents"] = "DOCUMENTS";
        Directory2["Data"] = "DATA";
        Directory2["Library"] = "LIBRARY";
        Directory2["Cache"] = "CACHE";
        Directory2["External"] = "EXTERNAL";
        Directory2["ExternalStorage"] = "EXTERNAL_STORAGE";
        Directory2["ExternalCache"] = "EXTERNAL_CACHE";
        Directory2["LibraryNoCloud"] = "LIBRARY_NO_CLOUD";
        Directory2["Temporary"] = "TEMPORARY";
      })(Directory || (Directory = {}));
      (function(Encoding2) {
        Encoding2["UTF8"] = "utf8";
        Encoding2["ASCII"] = "ascii";
        Encoding2["UTF16"] = "utf16";
      })(Encoding || (Encoding = {}));
    }
  });

  // node_modules/@capacitor/filesystem/dist/esm/web.js
  var web_exports = {};
  __export(web_exports, {
    FilesystemWeb: () => FilesystemWeb
  });
  function resolve(path) {
    const posix = path.split("/").filter((item) => item !== ".");
    const newPosix = [];
    posix.forEach((item) => {
      if (item === ".." && newPosix.length > 0 && newPosix[newPosix.length - 1] !== "..") {
        newPosix.pop();
      } else {
        newPosix.push(item);
      }
    });
    return newPosix.join("/");
  }
  function isPathParent(parent, children) {
    parent = resolve(parent);
    children = resolve(children);
    const pathsA = parent.split("/");
    const pathsB = children.split("/");
    return parent !== children && pathsA.every((value, index) => value === pathsB[index]);
  }
  var FilesystemWeb;
  var init_web = __esm({
    "node_modules/@capacitor/filesystem/dist/esm/web.js"() {
      init_dist();
      init_definitions();
      FilesystemWeb = class _FilesystemWeb extends WebPlugin {
        constructor() {
          super(...arguments);
          this.DB_VERSION = 1;
          this.DB_NAME = "Disc";
          this._writeCmds = ["add", "put", "delete"];
          this.downloadFile = async (options) => {
            var _a, _b;
            const requestInit = buildRequestInit(options, options.webFetchExtra);
            const response = await fetch(options.url, requestInit);
            let blob;
            if (!options.progress)
              blob = await response.blob();
            else if (!(response === null || response === void 0 ? void 0 : response.body))
              blob = new Blob();
            else {
              const reader = response.body.getReader();
              let bytes = 0;
              const chunks = [];
              const contentType = response.headers.get("content-type");
              const contentLength = parseInt(response.headers.get("content-length") || "0", 10);
              while (true) {
                const { done, value } = await reader.read();
                if (done)
                  break;
                chunks.push(value);
                bytes += (value === null || value === void 0 ? void 0 : value.length) || 0;
                const status = {
                  url: options.url,
                  bytes,
                  contentLength
                };
                this.notifyListeners("progress", status);
              }
              const allChunks = new Uint8Array(bytes);
              let position = 0;
              for (const chunk of chunks) {
                if (typeof chunk === "undefined")
                  continue;
                allChunks.set(chunk, position);
                position += chunk.length;
              }
              blob = new Blob([allChunks.buffer], { type: contentType || void 0 });
            }
            const result = await this.writeFile({
              path: options.path,
              directory: (_a = options.directory) !== null && _a !== void 0 ? _a : void 0,
              recursive: (_b = options.recursive) !== null && _b !== void 0 ? _b : false,
              data: blob
            });
            return { path: result.uri, blob };
          };
        }
        readFileInChunks(_options, _callback) {
          throw this.unavailable("Method not implemented.");
        }
        async initDb() {
          if (this._db !== void 0) {
            return this._db;
          }
          if (!("indexedDB" in window)) {
            throw this.unavailable("This browser doesn't support IndexedDB");
          }
          return new Promise((resolve2, reject) => {
            const request = indexedDB.open(this.DB_NAME, this.DB_VERSION);
            request.onupgradeneeded = _FilesystemWeb.doUpgrade;
            request.onsuccess = () => {
              this._db = request.result;
              resolve2(request.result);
            };
            request.onerror = () => reject(request.error);
            request.onblocked = () => {
              console.warn("db blocked");
            };
          });
        }
        static doUpgrade(event) {
          const eventTarget = event.target;
          const db = eventTarget.result;
          switch (event.oldVersion) {
            case 0:
            case 1:
            default: {
              if (db.objectStoreNames.contains("FileStorage")) {
                db.deleteObjectStore("FileStorage");
              }
              const store = db.createObjectStore("FileStorage", { keyPath: "path" });
              store.createIndex("by_folder", "folder");
            }
          }
        }
        async dbRequest(cmd, args) {
          const readFlag = this._writeCmds.indexOf(cmd) !== -1 ? "readwrite" : "readonly";
          return this.initDb().then((conn) => {
            return new Promise((resolve2, reject) => {
              const tx = conn.transaction(["FileStorage"], readFlag);
              const store = tx.objectStore("FileStorage");
              const req = store[cmd](...args);
              req.onsuccess = () => resolve2(req.result);
              req.onerror = () => reject(req.error);
            });
          });
        }
        async dbIndexRequest(indexName, cmd, args) {
          const readFlag = this._writeCmds.indexOf(cmd) !== -1 ? "readwrite" : "readonly";
          return this.initDb().then((conn) => {
            return new Promise((resolve2, reject) => {
              const tx = conn.transaction(["FileStorage"], readFlag);
              const store = tx.objectStore("FileStorage");
              const index = store.index(indexName);
              const req = index[cmd](...args);
              req.onsuccess = () => resolve2(req.result);
              req.onerror = () => reject(req.error);
            });
          });
        }
        getPath(directory, uriPath) {
          const cleanedUriPath = uriPath !== void 0 ? uriPath.replace(/^[/]+|[/]+$/g, "") : "";
          let fsPath = "";
          if (directory !== void 0)
            fsPath += "/" + directory;
          if (uriPath !== "")
            fsPath += "/" + cleanedUriPath;
          return fsPath;
        }
        async clear() {
          const conn = await this.initDb();
          const tx = conn.transaction(["FileStorage"], "readwrite");
          const store = tx.objectStore("FileStorage");
          store.clear();
        }
        /**
         * Read a file from disk
         * @param options options for the file read
         * @return a promise that resolves with the read file data result
         */
        async readFile(options) {
          const path = this.getPath(options.directory, options.path);
          const entry = await this.dbRequest("get", [path]);
          if (entry === void 0)
            throw Error("File does not exist.");
          return { data: entry.content ? entry.content : "" };
        }
        /**
         * Write a file to disk in the specified location on device
         * @param options options for the file write
         * @return a promise that resolves with the file write result
         */
        async writeFile(options) {
          const path = this.getPath(options.directory, options.path);
          let data = options.data;
          const encoding = options.encoding;
          const doRecursive = options.recursive;
          const occupiedEntry = await this.dbRequest("get", [path]);
          if (occupiedEntry && occupiedEntry.type === "directory")
            throw Error("The supplied path is a directory.");
          const parentPath = path.substr(0, path.lastIndexOf("/"));
          const parentEntry = await this.dbRequest("get", [parentPath]);
          if (parentEntry === void 0) {
            const subDirIndex = parentPath.indexOf("/", 1);
            if (subDirIndex !== -1) {
              const parentArgPath = parentPath.substr(subDirIndex);
              await this.mkdir({
                path: parentArgPath,
                directory: options.directory,
                recursive: doRecursive
              });
            }
          }
          if (!encoding && !(data instanceof Blob)) {
            data = data.indexOf(",") >= 0 ? data.split(",")[1] : data;
            if (!this.isBase64String(data))
              throw Error("The supplied data is not valid base64 content.");
          }
          const now = Date.now();
          const pathObj = {
            path,
            folder: parentPath,
            type: "file",
            size: data instanceof Blob ? data.size : data.length,
            ctime: now,
            mtime: now,
            content: data
          };
          await this.dbRequest("put", [pathObj]);
          return {
            uri: pathObj.path
          };
        }
        /**
         * Append to a file on disk in the specified location on device
         * @param options options for the file append
         * @return a promise that resolves with the file write result
         */
        async appendFile(options) {
          const path = this.getPath(options.directory, options.path);
          let data = options.data;
          const encoding = options.encoding;
          const parentPath = path.substr(0, path.lastIndexOf("/"));
          const now = Date.now();
          let ctime = now;
          const occupiedEntry = await this.dbRequest("get", [path]);
          if (occupiedEntry && occupiedEntry.type === "directory")
            throw Error("The supplied path is a directory.");
          const parentEntry = await this.dbRequest("get", [parentPath]);
          if (parentEntry === void 0) {
            const subDirIndex = parentPath.indexOf("/", 1);
            if (subDirIndex !== -1) {
              const parentArgPath = parentPath.substr(subDirIndex);
              await this.mkdir({
                path: parentArgPath,
                directory: options.directory,
                recursive: true
              });
            }
          }
          if (!encoding && !this.isBase64String(data))
            throw Error("The supplied data is not valid base64 content.");
          if (occupiedEntry !== void 0) {
            if (occupiedEntry.content instanceof Blob) {
              throw Error("The occupied entry contains a Blob object which cannot be appended to.");
            }
            if (occupiedEntry.content !== void 0 && !encoding) {
              data = btoa(atob(occupiedEntry.content) + atob(data));
            } else {
              data = occupiedEntry.content + data;
            }
            ctime = occupiedEntry.ctime;
          }
          const pathObj = {
            path,
            folder: parentPath,
            type: "file",
            size: data.length,
            ctime,
            mtime: now,
            content: data
          };
          await this.dbRequest("put", [pathObj]);
        }
        /**
         * Delete a file from disk
         * @param options options for the file delete
         * @return a promise that resolves with the deleted file data result
         */
        async deleteFile(options) {
          const path = this.getPath(options.directory, options.path);
          const entry = await this.dbRequest("get", [path]);
          if (entry === void 0)
            throw Error("File does not exist.");
          const entries = await this.dbIndexRequest("by_folder", "getAllKeys", [IDBKeyRange.only(path)]);
          if (entries.length !== 0)
            throw Error("Folder is not empty.");
          await this.dbRequest("delete", [path]);
        }
        /**
         * Create a directory.
         * @param options options for the mkdir
         * @return a promise that resolves with the mkdir result
         */
        async mkdir(options) {
          const path = this.getPath(options.directory, options.path);
          const doRecursive = options.recursive;
          const parentPath = path.substr(0, path.lastIndexOf("/"));
          const depth = (path.match(/\//g) || []).length;
          const parentEntry = await this.dbRequest("get", [parentPath]);
          const occupiedEntry = await this.dbRequest("get", [path]);
          if (depth === 1)
            throw Error("Cannot create Root directory");
          if (occupiedEntry !== void 0)
            throw Error("Current directory does already exist.");
          if (!doRecursive && depth !== 2 && parentEntry === void 0)
            throw Error("Parent directory must exist");
          if (doRecursive && depth !== 2 && parentEntry === void 0) {
            const parentArgPath = parentPath.substr(parentPath.indexOf("/", 1));
            await this.mkdir({
              path: parentArgPath,
              directory: options.directory,
              recursive: doRecursive
            });
          }
          const now = Date.now();
          const pathObj = {
            path,
            folder: parentPath,
            type: "directory",
            size: 0,
            ctime: now,
            mtime: now
          };
          await this.dbRequest("put", [pathObj]);
        }
        /**
         * Remove a directory
         * @param options the options for the directory remove
         */
        async rmdir(options) {
          const { path, directory, recursive } = options;
          const fullPath = this.getPath(directory, path);
          const entry = await this.dbRequest("get", [fullPath]);
          if (entry === void 0)
            throw Error("Folder does not exist.");
          if (entry.type !== "directory")
            throw Error("Requested path is not a directory");
          const readDirResult = await this.readdir({ path, directory });
          if (readDirResult.files.length !== 0 && !recursive)
            throw Error("Folder is not empty");
          for (const entry2 of readDirResult.files) {
            const entryPath = `${path}/${entry2.name}`;
            const entryObj = await this.stat({ path: entryPath, directory });
            if (entryObj.type === "file") {
              await this.deleteFile({ path: entryPath, directory });
            } else {
              await this.rmdir({ path: entryPath, directory, recursive });
            }
          }
          await this.dbRequest("delete", [fullPath]);
        }
        /**
         * Return a list of files from the directory (not recursive)
         * @param options the options for the readdir operation
         * @return a promise that resolves with the readdir directory listing result
         */
        async readdir(options) {
          const path = this.getPath(options.directory, options.path);
          const entry = await this.dbRequest("get", [path]);
          if (options.path !== "" && entry === void 0)
            throw Error("Folder does not exist.");
          const entries = await this.dbIndexRequest("by_folder", "getAllKeys", [IDBKeyRange.only(path)]);
          const files = await Promise.all(entries.map(async (e) => {
            let subEntry = await this.dbRequest("get", [e]);
            if (subEntry === void 0) {
              subEntry = await this.dbRequest("get", [e + "/"]);
            }
            return {
              name: e.substring(path.length + 1),
              type: subEntry.type,
              size: subEntry.size,
              ctime: subEntry.ctime,
              mtime: subEntry.mtime,
              uri: subEntry.path
            };
          }));
          return { files };
        }
        /**
         * Return full File URI for a path and directory
         * @param options the options for the stat operation
         * @return a promise that resolves with the file stat result
         */
        async getUri(options) {
          const path = this.getPath(options.directory, options.path);
          let entry = await this.dbRequest("get", [path]);
          if (entry === void 0) {
            entry = await this.dbRequest("get", [path + "/"]);
          }
          return {
            uri: (entry === null || entry === void 0 ? void 0 : entry.path) || path
          };
        }
        /**
         * Return data about a file
         * @param options the options for the stat operation
         * @return a promise that resolves with the file stat result
         */
        async stat(options) {
          const path = this.getPath(options.directory, options.path);
          let entry = await this.dbRequest("get", [path]);
          if (entry === void 0) {
            entry = await this.dbRequest("get", [path + "/"]);
          }
          if (entry === void 0)
            throw Error("Entry does not exist.");
          return {
            name: entry.path.substring(path.length + 1),
            type: entry.type,
            size: entry.size,
            ctime: entry.ctime,
            mtime: entry.mtime,
            uri: entry.path
          };
        }
        /**
         * Rename a file or directory
         * @param options the options for the rename operation
         * @return a promise that resolves with the rename result
         */
        async rename(options) {
          await this._copy(options, true);
          return;
        }
        /**
         * Copy a file or directory
         * @param options the options for the copy operation
         * @return a promise that resolves with the copy result
         */
        async copy(options) {
          return this._copy(options, false);
        }
        async requestPermissions() {
          return { publicStorage: "granted" };
        }
        async checkPermissions() {
          return { publicStorage: "granted" };
        }
        /**
         * Function that can perform a copy or a rename
         * @param options the options for the rename operation
         * @param doRename whether to perform a rename or copy operation
         * @return a promise that resolves with the result
         */
        async _copy(options, doRename = false) {
          let { toDirectory } = options;
          const { to, from, directory: fromDirectory } = options;
          if (!to || !from) {
            throw Error("Both to and from must be provided");
          }
          if (!toDirectory) {
            toDirectory = fromDirectory;
          }
          const fromPath = this.getPath(fromDirectory, from);
          const toPath = this.getPath(toDirectory, to);
          if (fromPath === toPath) {
            return {
              uri: toPath
            };
          }
          if (isPathParent(fromPath, toPath)) {
            throw Error("To path cannot contain the from path");
          }
          let toObj;
          try {
            toObj = await this.stat({
              path: to,
              directory: toDirectory
            });
          } catch (e) {
            const toPathComponents = to.split("/");
            toPathComponents.pop();
            const toPath2 = toPathComponents.join("/");
            if (toPathComponents.length > 0) {
              const toParentDirectory = await this.stat({
                path: toPath2,
                directory: toDirectory
              });
              if (toParentDirectory.type !== "directory") {
                throw new Error("Parent directory of the to path is a file");
              }
            }
          }
          if (toObj && toObj.type === "directory") {
            throw new Error("Cannot overwrite a directory with a file");
          }
          const fromObj = await this.stat({
            path: from,
            directory: fromDirectory
          });
          const updateTime = async (path, ctime2, mtime) => {
            const fullPath = this.getPath(toDirectory, path);
            const entry = await this.dbRequest("get", [fullPath]);
            entry.ctime = ctime2;
            entry.mtime = mtime;
            await this.dbRequest("put", [entry]);
          };
          const ctime = fromObj.ctime ? fromObj.ctime : Date.now();
          switch (fromObj.type) {
            // The "from" object is a file
            case "file": {
              const file = await this.readFile({
                path: from,
                directory: fromDirectory
              });
              if (doRename) {
                await this.deleteFile({
                  path: from,
                  directory: fromDirectory
                });
              }
              let encoding;
              if (!(file.data instanceof Blob) && !this.isBase64String(file.data)) {
                encoding = Encoding.UTF8;
              }
              const writeResult = await this.writeFile({
                path: to,
                directory: toDirectory,
                data: file.data,
                encoding
              });
              if (doRename) {
                await updateTime(to, ctime, fromObj.mtime);
              }
              return writeResult;
            }
            case "directory": {
              if (toObj) {
                throw Error("Cannot move a directory over an existing object");
              }
              try {
                await this.mkdir({
                  path: to,
                  directory: toDirectory,
                  recursive: false
                });
                if (doRename) {
                  await updateTime(to, ctime, fromObj.mtime);
                }
              } catch (e) {
              }
              const contents = (await this.readdir({
                path: from,
                directory: fromDirectory
              })).files;
              for (const filename of contents) {
                await this._copy({
                  from: `${from}/${filename.name}`,
                  to: `${to}/${filename.name}`,
                  directory: fromDirectory,
                  toDirectory
                }, doRename);
              }
              if (doRename) {
                await this.rmdir({
                  path: from,
                  directory: fromDirectory
                });
              }
            }
          }
          return {
            uri: toPath
          };
        }
        isBase64String(str) {
          try {
            return btoa(atob(str)) == str;
          } catch (err) {
            return false;
          }
        }
      };
      FilesystemWeb._debug = true;
    }
  });

  // bridge/library-shared.cjs
  var require_library_shared = __commonJS({
    "bridge/library-shared.cjs"(exports, module) {
      "use strict";
      function normalizeKeyword(s2) {
        return String(s2 || "").toLowerCase().replace(/\s+/g, "");
      }
      var OPEN_DAYS_KEEP = 400;
      function dayKey(d) {
        const p = (n) => String(n).padStart(2, "0");
        return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
      }
      function countOpenDay(at, data) {
        if (!data.openDays || typeof data.openDays !== "object") data.openDays = {};
        const k = dayKey(new Date(at));
        data.openDays[k] = (data.openDays[k] || 0) + 1;
        const keys = Object.keys(data.openDays);
        if (keys.length > OPEN_DAYS_KEEP) {
          keys.sort();
          for (const old of keys.slice(0, keys.length - OPEN_DAYS_KEEP)) delete data.openDays[old];
        }
      }
      function getOpenStats(openDays, now) {
        const days = openDays || {};
        const d = new Date(now);
        let opens7d = 0;
        let opens30d = 0;
        for (let i = 0; i < 30; i++) {
          const n = days[dayKey(d)] || 0;
          if (i < 7) opens7d += n;
          opens30d += n;
          d.setDate(d.getDate() - 1);
        }
        return { opens7d, opens30d };
      }
      var APP_FILE_RE = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.(pdf|jpg)$/i;
      var APP_TMP_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.json\.tmp$/i;
      var SETTINGS_STRINGS = [
        "notesEditorPath",
        "pdfReaderPath",
        "externalToolPath",
        "watchFolder",
        "watchCategory",
        "watchTreeUri",
        "watchFolderName",
        "externalToolPackage"
      ];
      var SETTINGS_BOOLEANS = ["resumeReading", "confetti", "openingAnimation", "watchEnabled", "dialTick"];
      var SETTINGS_NUMBERS = { dormantDays: 1, indexPageLimit: 1 };
      var SETTINGS_ENUMS = {
        coverSize: ["small", "medium", "large"],
        theme: ["auto", "ink", "paper", "dusk"],
        viewMode: ["grid", "spine", "shelf"],
        dialSound: ["mechanical", "classic", "paper"]
      };
      function applySettingsPatch(settings, patch) {
        let changed = false;
        for (const key of SETTINGS_STRINGS) {
          if (key in patch && settings[key] !== String(patch[key])) {
            settings[key] = String(patch[key]);
            changed = true;
          }
        }
        for (const key of SETTINGS_BOOLEANS) {
          const v = patch[key] === true;
          if (key in patch && settings[key] !== v) {
            settings[key] = v;
            changed = true;
          }
        }
        for (const key of Object.keys(SETTINGS_NUMBERS)) {
          if (!(key in patch)) continue;
          const n = Math.floor(Number(patch[key]));
          if (Number.isFinite(n) && n >= SETTINGS_NUMBERS[key] && settings[key] !== n) {
            settings[key] = n;
            changed = true;
          }
        }
        for (const key of Object.keys(SETTINGS_ENUMS)) {
          if (key in patch && SETTINGS_ENUMS[key].includes(patch[key]) && settings[key] !== patch[key]) {
            settings[key] = patch[key];
            changed = true;
          }
        }
        return changed;
      }
      function assertMoveCategory(categories, id, parentId) {
        const cat = categories.find((c) => c.id === id);
        if (!cat) throw new Error(`\u5206\u7C7B\u4E0D\u5B58\u5728: ${id}`);
        const target = parentId || null;
        if (target === id) throw new Error("\u4E0D\u80FD\u79FB\u52A8\u5230\u81EA\u8EAB");
        if (target != null) {
          let cursor = categories.find((c) => c.id === target);
          if (!cursor) throw new Error("\u76EE\u6807\u5206\u7C7B\u4E0D\u5B58\u5728");
          const seen = /* @__PURE__ */ new Set();
          while (cursor) {
            if (cursor.id === id) throw new Error("\u4E0D\u80FD\u79FB\u52A8\u5230\u81EA\u5DF1\u7684\u5B50\u5206\u7C7B\u4E0B");
            if (seen.has(cursor.id)) throw new Error("\u5206\u7C7B\u5C42\u7EA7\u6570\u636E\u5F02\u5E38\uFF08parentId \u6210\u73AF\uFF09\uFF0C\u8BF7\u5148\u4FEE\u590D library.json");
            seen.add(cursor.id);
            cursor = categories.find((c) => c.id === cursor.parentId) || null;
          }
        }
        return { cat, target };
      }
      module.exports = {
        normalizeKeyword,
        OPEN_DAYS_KEEP,
        dayKey,
        countOpenDay,
        getOpenStats,
        APP_FILE_RE,
        APP_TMP_RE,
        SETTINGS_STRINGS,
        SETTINGS_BOOLEANS,
        SETTINGS_NUMBERS,
        SETTINGS_ENUMS,
        applySettingsPatch,
        assertMoveCategory
      };
    }
  });

  // node_modules/@capacitor/app/dist/esm/web.js
  var web_exports2 = {};
  __export(web_exports2, {
    AppWeb: () => AppWeb
  });
  var AppWeb;
  var init_web2 = __esm({
    "node_modules/@capacitor/app/dist/esm/web.js"() {
      init_dist();
      AppWeb = class extends WebPlugin {
        constructor() {
          super();
          this.handleVisibilityChange = () => {
            const data = {
              isActive: document.hidden !== true
            };
            this.notifyListeners("appStateChange", data);
            if (document.hidden) {
              this.notifyListeners("pause", null);
            } else {
              this.notifyListeners("resume", null);
            }
          };
          document.addEventListener("visibilitychange", this.handleVisibilityChange, false);
        }
        exitApp() {
          throw this.unimplemented("Not implemented on web.");
        }
        async getInfo() {
          throw this.unimplemented("Not implemented on web.");
        }
        async getLaunchUrl() {
          return { url: "" };
        }
        async getState() {
          return { isActive: document.hidden !== true };
        }
        async minimizeApp() {
          throw this.unimplemented("Not implemented on web.");
        }
        async toggleBackButtonHandler() {
          throw this.unimplemented("Not implemented on web.");
        }
      };
    }
  });

  // node_modules/@capacitor/filesystem/dist/esm/index.js
  init_dist();

  // node_modules/@capacitor/synapse/dist/synapse.mjs
  function s(t) {
    t.CapacitorUtils.Synapse = new Proxy(
      {},
      {
        get(e, n) {
          return new Proxy({}, {
            get(w, o) {
              return (c, p, r) => {
                const i = t.Capacitor.Plugins[n];
                if (i === void 0) {
                  r(new Error(`Capacitor plugin ${n} not found`));
                  return;
                }
                if (typeof i[o] != "function") {
                  r(new Error(`Method ${o} not found in Capacitor plugin ${n}`));
                  return;
                }
                (async () => {
                  try {
                    const a = await i[o](c);
                    p(a);
                  } catch (a) {
                    r(a);
                  }
                })();
              };
            }
          });
        }
      }
    );
  }
  function u(t) {
    t.CapacitorUtils.Synapse = new Proxy(
      {},
      {
        get(e, n) {
          return t.cordova.plugins[n];
        }
      }
    );
  }
  function f(t = false) {
    typeof window > "u" || (window.CapacitorUtils = window.CapacitorUtils || {}, window.Capacitor !== void 0 && !t ? s(window) : window.cordova !== void 0 && u(window));
  }

  // node_modules/@capacitor/filesystem/dist/esm/index.js
  init_definitions();
  var Filesystem = registerPlugin("Filesystem", {
    web: () => Promise.resolve().then(() => (init_web(), web_exports)).then((m) => new m.FilesystemWeb())
  });
  f();

  // bridge/constants.mjs
  var LIB_ROOT = "SolaceLibrary";
  var LINK_COLOR_COUNT = 5;

  // bridge/file-errors.mjs
  function isNotFoundError(err) {
    if (err?.code) return err.code === "OS-PLUG-FILE-0008" || err.code === "ENOENT";
    return /does not exist|ENOENT|no such/i.test(String(err?.message || err || ""));
  }

  // bridge/fs-adapter.mjs
  var ROOT = LIB_ROOT;
  var DIR = Directory.External;
  var abs = (p) => `${ROOT}/${String(p).replace(/^\/+/, "")}`;
  function createFsAdapter({ filesystem = Filesystem } = {}) {
    async function statOf(p) {
      return filesystem.stat({ path: abs(p), directory: DIR });
    }
    const writeChains = /* @__PURE__ */ new Map();
    function atomicWrite(p, writeTmp) {
      const prev = writeChains.get(p) || Promise.resolve();
      const run = prev.then(async () => {
        const tmp = `${p}.tmp`;
        await writeTmp(tmp);
        await filesystem.rename({ from: abs(tmp), to: abs(p), directory: DIR, toDirectory: DIR });
      });
      const tail = run.then(() => {
      }, () => {
      });
      writeChains.set(p, tail);
      tail.then(() => {
        if (writeChains.get(p) === tail) writeChains.delete(p);
      });
      return run;
    }
    return {
      // 文本读写（library.json、索引分片、笔记）
      async readFileText(p) {
        const r = await filesystem.readFile({ path: abs(p), directory: DIR, encoding: Encoding.UTF8 });
        return r.data;
      },
      // base64 读写（PDF 副本、封面 jpg）
      async readFileB64(p) {
        const r = await filesystem.readFile({ path: abs(p), directory: DIR });
        return r.data;
      },
      writeFileAtomicText: (p, text) => atomicWrite(
        p,
        (tmp) => filesystem.writeFile({ path: abs(tmp), data: text, directory: DIR, encoding: Encoding.UTF8 })
      ),
      writeFileAtomicB64: (p, b64) => atomicWrite(
        p,
        (tmp) => filesystem.writeFile({ path: abs(tmp), data: b64, directory: DIR })
      ),
      async writeText(p, text) {
        await filesystem.writeFile({ path: abs(p), data: text, directory: DIR, encoding: Encoding.UTF8 });
      },
      async writeB64(p, b64) {
        await filesystem.writeFile({ path: abs(p), data: b64, directory: DIR });
      },
      async rename(from, to) {
        await filesystem.rename({ from: abs(from), to: abs(to), directory: DIR, toDirectory: DIR });
      },
      async exists(p) {
        try {
          await statOf(p);
          return true;
        } catch (err) {
          if (isNotFoundError(err)) return false;
          throw err;
        }
      },
      // { type: 'file'|'directory', size, mtime(ms), ctime(ms) }
      async stat(p) {
        return statOf(p);
      },
      // [{ name, type }]
      async readdir(p) {
        const r = await filesystem.readdir({ path: abs(p), directory: DIR });
        return r.files;
      },
      async mkdirp(p) {
        try {
          await filesystem.mkdir({ path: abs(p), directory: DIR, recursive: true });
        } catch (err) {
          if (err?.code !== "OS-PLUG-FILE-0010" && !/already exists|EEXIST/i.test(String(err?.message || err))) throw err;
        }
      },
      // 删除文件或目录（目录需 recursive）；返回是否删除成功，不抛错。
      // 与桌面端 rmSync({force:true}) 对齐：目标不存在也视为成功（没东西可清
      // 就不报 leftover）
      async rm(p, { recursive = false } = {}) {
        let st;
        try {
          st = await statOf(p);
        } catch (err) {
          return isNotFoundError(err);
        }
        try {
          if (st.type === "directory") {
            await filesystem.rmdir({ path: abs(p), directory: DIR, recursive });
          } else {
            await filesystem.deleteFile({ path: abs(p), directory: DIR });
          }
          return true;
        } catch (err) {
          return isNotFoundError(err);
        }
      }
    };
  }
  var fs = createFsAdapter();
  async function rootUri() {
    try {
      await fs.mkdirp("");
      return (await Filesystem.getUri({ path: ROOT, directory: DIR })).uri;
    } catch {
      return null;
    }
  }
  var rootFileBase = null;
  async function fileUrl(relPath) {
    if (!rootFileBase) {
      const r = await Filesystem.getUri({ path: ROOT, directory: DIR });
      const p = String(r.uri).replace(/^file:\/\//, "").replace(/\/+$/, "");
      rootFileBase = `https://localhost/_capacitor_file_${p}`;
    }
    return `${rootFileBase}/${String(relPath).replace(/^\/+/, "")}`;
  }

  // bridge/base64.mjs
  var TABLE = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  var LOOKUP = new Int16Array(128).fill(-1);
  for (let i = 0; i < TABLE.length; i++) LOOKUP[TABLE.charCodeAt(i)] = i;
  function bytesToBase64(bytes) {
    let out = "";
    for (let i = 0; i < bytes.length; i += 3) {
      const b0 = bytes[i];
      const b1 = i + 1 < bytes.length ? bytes[i + 1] : 0;
      const b2 = i + 2 < bytes.length ? bytes[i + 2] : 0;
      out += TABLE[b0 >> 2];
      out += TABLE[(b0 & 3) << 4 | b1 >> 4];
      out += i + 1 < bytes.length ? TABLE[(b1 & 15) << 2 | b2 >> 6] : "=";
      out += i + 2 < bytes.length ? TABLE[b2 & 63] : "=";
    }
    return out;
  }
  function base64ToBytes(b64) {
    if (typeof b64 !== "string") throw new Error("\u975E\u6CD5 base64 \u6570\u636E");
    const stripped = b64.replace(/[\r\n\s]/g, "");
    const padIdx = stripped.indexOf("=");
    let clean;
    if (padIdx >= 0) {
      const pad = stripped.slice(padIdx);
      if (pad !== "=" && pad !== "==" || stripped.length % 4 !== 0) {
        throw new Error("\u975E\u6CD5 base64 \u6570\u636E");
      }
      clean = stripped.slice(0, padIdx);
    } else {
      clean = stripped;
    }
    if (clean.length % 4 === 1) throw new Error("\u975E\u6CD5 base64 \u6570\u636E");
    const out = new Uint8Array(Math.floor(clean.length * 3 / 4));
    let o = 0;
    let buf = 0;
    let bits = 0;
    for (let i = 0; i < clean.length; i++) {
      const code = clean.charCodeAt(i);
      if (code > 127) throw new Error("\u975E\u6CD5 base64 \u6570\u636E");
      const v = LOOKUP[code];
      if (v < 0) throw new Error("\u975E\u6CD5 base64 \u6570\u636E");
      buf = buf << 6 | v;
      bits += 6;
      if (bits >= 8) {
        bits -= 8;
        out[o++] = buf >> bits & 255;
      }
    }
    return out.subarray(0, o);
  }

  // bridge/serial-queue.mjs
  function createSerialQueue() {
    let tail = Promise.resolve();
    return {
      run(fn) {
        const p = tail.then(fn);
        tail = p.then(() => {
        }, () => {
        });
        return p;
      },
      // 队列当前尾部（错误已吞）：await settled() = 等全部在途任务结算。
      // 读排队于写链尾（不读旧态）的场景用它
      settled() {
        return tail;
      }
    };
  }

  // bridge/library-core.mjs
  var import_library_shared = __toESM(require_library_shared(), 1);
  function createLibrary({ fs: fs2, sha256, randomUUID: randomUUID2, hashStorageFile, beforeFileCleanup, now = () => /* @__PURE__ */ new Date() }) {
    let data = null;
    let committedData = null;
    let startupNotice = null;
    let textIndexMeta = { version: 1, entries: {} };
    let legacyMigration = null;
    let cleanupQueue = [];
    let docsById = /* @__PURE__ */ new Map();
    let committedDocsById = /* @__PURE__ */ new Map();
    function rebuildDocIndex() {
      docsById = /* @__PURE__ */ new Map();
      for (const d of data.documents) docsById.set(d.id, d);
    }
    function commitSnapshot() {
      committedData = structuredClone(data);
      committedDocsById = /* @__PURE__ */ new Map();
      for (const d of committedData.documents) committedDocsById.set(d.id, d);
    }
    const mutationQ = createSerialQueue();
    function mutate(fn) {
      return mutationQ.run(async () => {
        const before = committedData ? null : structuredClone(data);
        const beforeMeta = structuredClone(textIndexMeta);
        try {
          const result = await fn();
          return structuredClone(result);
        } catch (err) {
          if (committedData || before) data = structuredClone(committedData || before);
          rebuildDocIndex();
          textIndexMeta = beforeMeta;
          shardCache.clear();
          shardCacheChars = 0;
          throw err;
        }
      });
    }
    const mutator = (fn) => (...args) => mutate(() => fn(...args));
    async function nextCorruptName(p) {
      let backup = `${p}.corrupt`;
      let suffix = 1;
      while (await fs2.exists(backup)) backup = `${p}.corrupt.${suffix++}`;
      return backup;
    }
    async function init() {
      startupNotice = null;
      try {
        await loadRoot();
      } catch (err) {
        if (err.code !== "LIBRARY_CORRUPT") throw err;
        const backup = await nextCorruptName("library.json");
        try {
          await fs2.rename("library.json", backup);
        } catch {
        }
        startupNotice = `\u8D44\u6599\u5E93\u6570\u636E\u6587\u4EF6\u635F\u574F\uFF0C\u5DF2\u65B0\u5EFA\u7A7A\u8D44\u6599\u5E93\u3002
\u539F\u6587\u4EF6\u4FDD\u7559\u4E3A\u8D44\u6599\u5E93\u5185 ${backup}\uFF0C\u5E93\u5185 PDF \u526F\u672C\u4E0E\u5168\u6587\u7D22\u5F15\u672A\u5220\u9664\uFF0C\u53EF\u624B\u52A8\u53D6\u56DE\u6216\u91CD\u65B0\u5BFC\u5165\u3002`;
        await loadRoot({ sweep: false });
      }
      try {
        cleanupQueue = await readCleanupQueue();
      } catch {
        cleanupQueue = [];
      }
      await retryCleanupQueue();
      commitSnapshot();
    }
    async function loadRoot(opts = {}) {
      await fs2.mkdirp("files");
      await fs2.mkdirp("covers");
      await fs2.mkdirp("textindex");
      if (await fs2.exists("library.json")) {
        const raw = await fs2.readFileText("library.json");
        let parsed;
        try {
          parsed = JSON.parse(raw);
          assertLibraryShape(parsed);
        } catch (err) {
          err.code = "LIBRARY_CORRUPT";
          throw err;
        }
        data = parsed;
      } else {
        data = {
          version: 1,
          createdAt: now().toISOString(),
          categories: [],
          // { id, name, parentId: null }，parentId 构成分类树
          tags: [],
          // { id, name }
          documents: [],
          // 见 importFile()
          history: [],
          // 打开事件 { docId, at, type }
          smartShelves: [],
          // { id, name, filters }
          settings: { theme: "auto", viewMode: "grid" }
        };
        await save();
      }
      if (!Array.isArray(data.history)) data.history = [];
      if (!Array.isArray(data.smartShelves)) data.smartShelves = [];
      if (!data.settings) data.settings = { theme: "auto", viewMode: "grid" };
      normalizeDocuments();
      normalizeOpenDays();
      rebuildDocIndex();
      shardCache.clear();
      shardCacheChars = 0;
      legacyMigration = null;
      textIndexMeta = await readTextIndexMeta();
      if (opts.sweep !== false) await pruneTextIndexMeta();
      if (opts.sweep !== false) await sweepOrphans();
    }
    function getData() {
      return structuredClone(committedData || data);
    }
    function hasDocument(id) {
      return (committedData ? committedDocsById : docsById).has(String(id));
    }
    function getDocument(id) {
      const doc = (committedData ? committedDocsById : docsById).get(String(id));
      return doc ? structuredClone(doc) : null;
    }
    function getSettings() {
      const s2 = (committedData || data)?.settings;
      return s2 && typeof s2 === "object" && !Array.isArray(s2) ? { ...s2 } : {};
    }
    function hasCategory(id) {
      const d = committedData || data;
      return !!id && Array.isArray(d?.categories) && d.categories.some((c) => c.id === id);
    }
    function getStartupNotice() {
      return startupNotice;
    }
    const DOC_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    function assertDocumentId(id) {
      if (typeof id !== "string" || !DOC_ID_RE.test(id)) throw new Error("\u975E\u6CD5\u6587\u6863\u6807\u8BC6");
      return id;
    }
    const CUUID = DOC_ID_RE.source.slice(1, -1);
    const CLEANUP_PATH_RE = new RegExp(
      `^(?:files/${CUUID}\\.pdf|covers/${CUUID}\\.jpg|textindex/${CUUID}\\.json|annotations/${CUUID}(?:\\.corrupt-\\d+)?\\.json|links/${CUUID}(?:\\.corrupt-\\d+)?\\.json|notes/${CUUID})$`,
      "i"
    );
    function normalizeCleanupQueue(arr) {
      if (!Array.isArray(arr)) return null;
      const out = [];
      const seen = /* @__PURE__ */ new Set();
      for (const e of arr) {
        if (!e || typeof e.path !== "string" || !CLEANUP_PATH_RE.test(e.path)) continue;
        if (seen.has(e.path)) continue;
        seen.add(e.path);
        out.push({ path: e.path, recursive: e.path.startsWith("notes/") });
      }
      return out;
    }
    async function readCleanupQueue() {
      let raw;
      try {
        raw = await fs2.readFileText("cleanup-queue.json");
      } catch (err) {
        if (isNotFoundError(err)) return [];
        throw err;
      }
      let arr = null;
      try {
        arr = normalizeCleanupQueue(JSON.parse(raw));
      } catch {
        arr = null;
      }
      if (arr) return arr;
      try {
        await fs2.rename("cleanup-queue.json", await nextCorruptName("cleanup-queue.json"));
      } catch {
      }
      return [];
    }
    async function saveCleanupQueue() {
      if (!cleanupQueue.length) {
        if (await fs2.exists("cleanup-queue.json")) {
          if (!await fs2.rm("cleanup-queue.json")) throw new Error("\u6E05\u7406\u961F\u5217\u5220\u9664\u5931\u8D25");
        }
        return;
      }
      await fs2.writeFileAtomicText("cleanup-queue.json", JSON.stringify(cleanupQueue));
    }
    async function enqueueCleanup(entries) {
      if (!Array.isArray(entries) || !entries.length) return;
      const seen = new Set(cleanupQueue.map((e) => e.path));
      let added = false;
      for (const e of entries) {
        if (!e || !CLEANUP_PATH_RE.test(e.path) || seen.has(e.path)) continue;
        cleanupQueue.push({ path: e.path, recursive: e.path.startsWith("notes/") });
        seen.add(e.path);
        added = true;
      }
      if (added) await saveCleanupQueue();
    }
    async function retryCleanupQueue() {
      if (!cleanupQueue.length) return;
      const remaining = [];
      let changed = false;
      for (const e of cleanupQueue) {
        let ok = false;
        try {
          ok = await fs2.rm(e.path, { recursive: e.recursive });
        } catch {
          ok = false;
        }
        if (ok) changed = true;
        else remaining.push(e);
      }
      cleanupQueue = remaining;
      if (changed) {
        try {
          await saveCleanupQueue();
        } catch {
        }
      }
    }
    function assertLibraryShape(obj = data) {
      if (!obj || typeof obj !== "object" || Array.isArray(obj)) throw new Error("\u4E0D\u662F\u5BF9\u8C61");
      for (const key of ["documents", "categories", "tags"]) {
        if (!Array.isArray(obj[key])) throw new Error(`\u7F3A\u5C11 ${key} \u96C6\u5408`);
      }
      const ids = /* @__PURE__ */ new Set();
      for (const doc of obj.documents) {
        if (!doc || typeof doc !== "object" || Array.isArray(doc)) throw new Error("\u975E\u6CD5\u6587\u6863\u6761\u76EE");
        const id = assertDocumentId(doc.id).toLowerCase();
        if (ids.has(id)) throw new Error("\u6587\u6863\u6807\u8BC6\u91CD\u590D");
        ids.add(id);
      }
    }
    async function save() {
      await fs2.writeFileAtomicText("library.json", JSON.stringify(data, null, 2));
      commitSnapshot();
    }
    const stemOf = (name) => String(name || "").replace(/\.[^.\\/]+$/, "");
    function normalizeDocuments() {
      for (const d of data.documents) {
        if (!Array.isArray(d.tagIds)) d.tagIds = [];
        if (d.categoryId === void 0) d.categoryId = null;
        if (!Number.isFinite(d.openCount)) d.openCount = 0;
        if (typeof d.title !== "string" || !d.title) d.title = stemOf(d.fileName) || "\u672A\u547D\u540D\u6587\u6863";
      }
    }
    function findDoc(id) {
      const doc = docsById.get(id) || data.documents.find((d) => d.id === id);
      if (!doc) throw new Error(`\u6587\u6863\u4E0D\u5B58\u5728: ${id}`);
      return doc;
    }
    async function findDuplicateAndBackfill(hash, size) {
      let backfilled = false;
      let dup = null;
      for (const d of data.documents) {
        if (d.hash) {
          if (d.hash === hash) {
            dup = d;
            break;
          }
          continue;
        }
        if (d.size !== size) continue;
        try {
          if (hashStorageFile) {
            d.hash = (await hashStorageFile(`files/${d.id}.pdf`)).hash;
          } else {
            d.hash = await sha256(base64ToBytes(await fs2.readFileB64(`files/${d.id}.pdf`)));
          }
          backfilled = true;
          if (d.hash === hash) dup = d;
        } catch {
        }
        if (dup) break;
      }
      if (backfilled) await save();
      return dup;
    }
    function importWith(meta, performCopy) {
      return mutate(() => importWithLocked(meta, performCopy));
    }
    async function importWithLocked(meta, performCopy) {
      const name = String(meta.fileName || "");
      if (!name.toLowerCase().endsWith(".pdf")) throw new Error("\u4EC5\u652F\u6301 PDF \u6587\u4EF6");
      const size = Math.floor(Number(meta.size));
      const hash = String(meta.hash || "");
      if (!Number.isFinite(size) || size <= 0) throw new Error("\u6587\u4EF6\u5185\u5BB9\u4E3A\u7A7A\u6216\u8BFB\u53D6\u5931\u8D25\uFF0C\u672A\u5BFC\u5165");
      if (!hash) throw new Error("\u7F3A\u5C11\u5185\u5BB9\u54C8\u5E0C");
      const dup = await findDuplicateAndBackfill(hash, size);
      if (dup) {
        const err = new Error(`\u4E0E\u5DF2\u5165\u5E93\u7684\u300A${dup.title}\u300B\u5185\u5BB9\u76F8\u540C`);
        err.duplicate = { title: dup.title, docId: dup.id };
        throw err;
      }
      const id = randomUUID2();
      const target = `files/${id}.pdf`;
      let committed = false;
      try {
        await performCopy(target);
        const doc = {
          id,
          title: stemOf(name),
          fileName: name,
          originalPath: null,
          // 平板端拿不到来源路径；字段保留，两端数据形状一致
          size,
          hash,
          addedAt: now().toISOString(),
          openedAt: null,
          openCount: 0,
          categoryId: null,
          tagIds: []
        };
        data.documents.push(doc);
        rebuildDocIndex();
        try {
          await save();
        } catch (err) {
          data.documents = data.documents.filter((d) => d !== doc);
          rebuildDocIndex();
          throw err;
        }
        committed = true;
        return doc;
      } finally {
        if (!committed) await fs2.rm(target);
      }
    }
    function importFile(file) {
      const bytes = file.bytes instanceof Uint8Array ? file.bytes : new Uint8Array(file.bytes);
      if (!bytes || !bytes.length) return Promise.reject(new Error("\u6587\u4EF6\u5185\u5BB9\u4E3A\u7A7A\u6216\u8BFB\u53D6\u5931\u8D25\uFF0C\u672A\u5BFC\u5165"));
      const name = String(file.fileName || "");
      if (!name.toLowerCase().endsWith(".pdf")) {
        return Promise.reject(new Error("\u4EC5\u652F\u6301 PDF \u6587\u4EF6"));
      }
      return (async () => {
        const size = Number.isFinite(file.size) && file.size > 0 ? file.size : bytes.length;
        const hash = await sha256(bytes);
        return importWith({ fileName: name, size, hash }, async (dest) => {
          await fs2.writeB64(dest, bytesToBase64(bytes));
        });
      })();
    }
    async function importVia(meta, performCopyAndHash) {
      const name = String(meta?.fileName || "");
      if (!name.toLowerCase().endsWith(".pdf")) throw new Error("\u4EC5\u652F\u6301 PDF \u6587\u4EF6");
      const id = randomUUID2();
      const staging = `files/.incoming-${id}.pdf`;
      let info;
      try {
        info = await performCopyAndHash(staging);
      } catch (err) {
        await fs2.rm(staging);
        throw err;
      }
      const size = Math.floor(Number(info?.size));
      const hash = String(info?.hash || "");
      if (!Number.isFinite(size) || size <= 0 || !hash) {
        await fs2.rm(staging);
        throw new Error("\u6587\u4EF6\u5185\u5BB9\u4E3A\u7A7A\u6216\u8BFB\u53D6\u5931\u8D25\uFF0C\u672A\u5BFC\u5165");
      }
      try {
        return await mutate(() => importViaCommit({ id, name, staging, size, hash }));
      } catch (err) {
        await fs2.rm(staging);
        throw err;
      }
    }
    async function importViaCommit({ id, name, staging, size, hash }) {
      const target = `files/${id}.pdf`;
      let committed = false;
      try {
        const dup = await findDuplicateAndBackfill(hash, size);
        if (dup) {
          const err = new Error(`\u4E0E\u5DF2\u5165\u5E93\u7684\u300A${dup.title}\u300B\u5185\u5BB9\u76F8\u540C`);
          err.duplicate = { title: dup.title, docId: dup.id };
          throw err;
        }
        await fs2.rename(staging, target);
        const doc = {
          id,
          title: stemOf(name),
          fileName: name,
          originalPath: null,
          size,
          hash,
          addedAt: now().toISOString(),
          openedAt: null,
          openCount: 0,
          categoryId: null,
          tagIds: []
        };
        data.documents.push(doc);
        rebuildDocIndex();
        try {
          await save();
        } catch (err) {
          data.documents = data.documents.filter((d) => d !== doc);
          rebuildDocIndex();
          throw err;
        }
        committed = true;
        return doc;
      } finally {
        if (!committed) {
          await fs2.rm(staging);
          await fs2.rm(target);
        }
      }
    }
    function applyDocPatch(doc, patch) {
      if (!patch || typeof patch !== "object") return;
      if ("title" in patch) {
        const t = String(patch.title == null ? "" : patch.title).trim();
        doc.title = t || stemOf(doc.fileName) || "\u672A\u547D\u540D\u6587\u6863";
      }
      if ("categoryId" in patch) {
        doc.categoryId = patch.categoryId == null ? null : String(patch.categoryId);
      }
      if ("tagIds" in patch) {
        doc.tagIds = Array.isArray(patch.tagIds) ? patch.tagIds.map(String) : doc.tagIds;
      }
    }
    async function updateDoc(id, patch) {
      const doc = findDoc(id);
      applyDocPatch(doc, patch);
      await save();
      return structuredClone(doc);
    }
    async function updateDocs(ids, patch) {
      const updated = [];
      const skipped = [];
      const seen = /* @__PURE__ */ new Set();
      for (const rawId of Array.isArray(ids) ? ids : []) {
        const id = String(rawId);
        if (seen.has(id)) continue;
        seen.add(id);
        const doc = docsById.get(id);
        if (!doc) {
          skipped.push(id);
          continue;
        }
        applyDocPatch(doc, patch || {});
        updated.push(structuredClone(doc));
      }
      if (updated.length) await save();
      return { updated, skipped };
    }
    async function cleanupRemovedDoc(doc, opts) {
      const leftovers = [];
      const cleanupPaths = [];
      const base = (p) => p.split("/").pop();
      const fail = (p, recursive = false) => {
        leftovers.push(base(p));
        cleanupPaths.push({ path: p, recursive });
      };
      for (const p of [`files/${doc.id}.pdf`, `covers/${doc.id}.jpg`, `textindex/${doc.id}.json`, `annotations/${doc.id}.json`, `links/${doc.id}.json`]) {
        if (!await fs2.rm(p)) fail(p);
      }
      for (const dir of ["annotations", "links"]) {
        let entries = [];
        try {
          entries = await fs2.readdir(dir);
        } catch {
        }
        const re = new RegExp(`^${doc.id}\\.corrupt-\\d+\\.json$`, "i");
        for (const e of entries) {
          if (!re.test(e.name)) continue;
          const p = `${dir}/${e.name}`;
          if (!await fs2.rm(p)) fail(p);
        }
      }
      let notesKeptTo = null;
      let notesPurged = false;
      const notesDir = `notes/${doc.id}`;
      let hasNotes = false;
      try {
        hasNotes = await fs2.exists(notesDir);
      } catch {
        if (opts.keepNotes) leftovers.push(base(notesDir));
        else fail(notesDir, true);
      }
      if (opts.keepNotes && hasNotes) {
        const safe = String(doc.title || "").replace(/[\\/:*?"<>|]/g, "_").trim().slice(0, 40).replace(/[\s.]+$/, "").trim() || "\u672A\u547D\u540D";
        const p = (n2) => String(n2).padStart(2, "0");
        const t = now();
        const stamp = `${t.getFullYear()}${p(t.getMonth() + 1)}${p(t.getDate())}-${p(t.getHours())}${p(t.getMinutes())}${p(t.getSeconds())}`;
        let dest = `notes/\u5DF2\u5220\u4E66-${safe}-${stamp}`;
        let n = 2;
        try {
          while (await fs2.exists(dest)) dest = `notes/\u5DF2\u5220\u4E66-${safe}-${stamp} (${n++})`;
          await fs2.rename(notesDir, dest);
          notesKeptTo = base(dest);
        } catch {
          leftovers.push(base(notesDir));
        }
      } else if (hasNotes) {
        if (await fs2.rm(notesDir, { recursive: true })) notesPurged = true;
        else fail(notesDir, true);
      }
      return { id: doc.id, title: doc.title, leftovers, cleanupPaths, notesKeptTo, notesPurged };
    }
    async function removeDocsLocked(docs, opts = {}) {
      if (!docs.length) return [];
      const ids = new Set(docs.map((d) => d.id));
      data.documents = data.documents.filter((d) => !ids.has(d.id));
      rebuildDocIndex();
      await save();
      let metaChanged = false;
      for (const doc of docs) {
        if (textIndexMeta.entries[doc.id]) {
          delete textIndexMeta.entries[doc.id];
          dropShardCache(doc.id);
          metaChanged = true;
        }
      }
      let metaFailed = false;
      if (metaChanged) {
        try {
          await saveTextIndexMeta();
        } catch {
          metaFailed = true;
        }
      }
      if (beforeFileCleanup) {
        try {
          await beforeFileCleanup(docs.map((d) => d.id));
        } catch {
        }
      }
      const results = [];
      const cleanupPaths = [];
      for (const doc of docs) {
        const r = await cleanupRemovedDoc(doc, opts);
        if (r.cleanupPaths) cleanupPaths.push(...r.cleanupPaths);
        if (metaFailed && results.length === 0) r.leftovers.push("textindex/index.json");
        results.push(r);
      }
      if (cleanupPaths.length) {
        try {
          await enqueueCleanup(cleanupPaths);
        } catch {
        }
      }
      return results;
    }
    async function removeDoc(id, opts = {}) {
      const doc = findDoc(id);
      const [result] = await removeDocsLocked([doc], opts);
      return result;
    }
    async function removeDocs(ids, opts = {}) {
      const docs = [];
      const skipped = [];
      const seen = /* @__PURE__ */ new Set();
      for (const rawId of Array.isArray(ids) ? ids : []) {
        const id = String(rawId);
        if (seen.has(id)) continue;
        seen.add(id);
        const doc = docsById.get(id);
        if (doc) docs.push(doc);
        else skipped.push(id);
      }
      const removed = await removeDocsLocked(docs, opts || {});
      return { removed, skipped };
    }
    async function readFileBuffer(id) {
      const doc = findDoc(id);
      try {
        return base64ToBytes(await fs2.readFileB64(`files/${doc.id}.pdf`));
      } catch (err) {
        if (isNotFoundError(err)) {
          throw new Error("\u5E93\u5185 PDF \u526F\u672C\u5DF2\u4E22\u5931\uFF0C\u8BF7\u5220\u9664\u8FD9\u672C\u4E66\u540E\u91CD\u65B0\u5BFC\u5165\uFF08\u539F\u6587\u4EF6\u4E0D\u53D7\u5F71\u54CD\uFF09");
        }
        throw err;
      }
    }
    async function markOpened(id, type = "open") {
      const doc = findDoc(id);
      doc.openedAt = now().toISOString();
      doc.openCount += 1;
      data.history.push({ docId: id, at: doc.openedAt, type });
      if (data.history.length > 200) data.history = data.history.slice(-200);
      countOpenDay(doc.openedAt);
      await save();
    }
    const dayKey = import_library_shared.default.dayKey;
    function countOpenDay(at) {
      import_library_shared.default.countOpenDay(at, data);
    }
    function getOpenStats() {
      return import_library_shared.default.getOpenStats((committedData || data).openDays, now());
    }
    function normalizeOpenDays() {
      if (data.openDays && typeof data.openDays === "object") return;
      data.openDays = {};
      for (const h of data.history) {
        if (!h || !h.at) continue;
        const d = new Date(h.at);
        if (Number.isNaN(d.getTime())) continue;
        const k = dayKey(d);
        data.openDays[k] = (data.openDays[k] || 0) + 1;
      }
    }
    async function setProgress(id, page, totalPages) {
      const doc = findDoc(id);
      page = Math.floor(Number(page));
      totalPages = Math.floor(Number(totalPages));
      if (!Number.isFinite(page) || !Number.isFinite(totalPages) || page < 1 || totalPages < 1) return structuredClone(doc);
      doc.progress = { page: Math.min(page, totalPages), totalPages, at: now().toISOString() };
      await save();
      return structuredClone(doc);
    }
    async function setCover(id, dataUrl) {
      const doc = findDoc(id);
      const hadCover = doc.hasCover === true;
      const m = /^data:image\/(png|jpeg);base64,(.+)$/.exec(String(dataUrl || ""));
      if (!m) throw new Error("\u65E0\u6548\u7684\u5C01\u9762\u6570\u636E");
      await fs2.writeFileAtomicB64(`covers/${id}.jpg`, m[2]);
      doc.hasCover = true;
      try {
        await save();
      } catch (err) {
        if (!hadCover) await fs2.rm(`covers/${id}.jpg`);
        throw err;
      }
      return true;
    }
    async function getCoverDataUrl(id) {
      findDoc(id);
      try {
        const b64 = await fs2.readFileB64(`covers/${id}.jpg`);
        const mime = b64.startsWith("iVBORw0KGgo") ? "image/png" : "image/jpeg";
        return `data:${mime};base64,${b64}`;
      } catch (err) {
        if (isNotFoundError(err)) return null;
        throw err;
      }
    }
    const normalizeKeyword = import_library_shared.default.normalizeKeyword;
    const shardCache = /* @__PURE__ */ new Map();
    let shardCacheChars = 0;
    const SHARD_CACHE_MAX_CHARS = 32 * 1024 * 1024;
    function cacheShard(id, pages) {
      let chars = 0;
      for (const p of pages) chars += p.length;
      if (chars > SHARD_CACHE_MAX_CHARS) return;
      const old = shardCache.get(id);
      if (old) {
        shardCache.delete(id);
        shardCacheChars -= old.chars;
      }
      shardCache.set(id, { pages, chars });
      shardCacheChars += chars;
      for (const [key, val] of shardCache) {
        if (shardCacheChars <= SHARD_CACHE_MAX_CHARS) break;
        if (key === id) continue;
        shardCache.delete(key);
        shardCacheChars -= val.chars;
      }
    }
    function dropShardCache(id) {
      const old = shardCache.get(id);
      if (!old) return;
      shardCache.delete(id);
      shardCacheChars -= old.chars;
    }
    async function writeShard(id, entry) {
      await fs2.writeFileAtomicText(`textindex/${id}.json`, JSON.stringify({
        pages: Array.isArray(entry.pages) ? entry.pages.map(String) : [],
        failed: !!entry.failed,
        ver: Number(entry.ver) || void 0,
        at: entry.at || now().toISOString()
      }));
    }
    async function readTextIndexMeta() {
      let raw;
      try {
        raw = await fs2.readFileText("textindex/index.json");
      } catch (err) {
        if (isNotFoundError(err)) return { version: 1, entries: {} };
        throw err;
      }
      let obj = null;
      try {
        obj = JSON.parse(raw);
      } catch {
        obj = null;
      }
      if (obj && obj.entries && typeof obj.entries === "object" && !Array.isArray(obj.entries)) {
        const entries = {};
        let invalid = false;
        for (const [id, e] of Object.entries(obj.entries)) {
          if (!DOC_ID_RE.test(id) || !e || typeof e !== "object" || Array.isArray(e)) {
            invalid = true;
            continue;
          }
          entries[id] = e;
        }
        if (!invalid) return { version: 1, entries };
        let archived = false;
        try {
          await fs2.rename("textindex/index.json", await nextCorruptName("textindex/index.json"));
          archived = true;
        } catch {
        }
        const cleaned = { version: 1, entries };
        if (archived && Object.keys(entries).length) {
          try {
            await fs2.writeFileAtomicText("textindex/index.json", JSON.stringify(cleaned));
          } catch {
          }
        }
        return cleaned;
      }
      try {
        await fs2.rename("textindex/index.json", await nextCorruptName("textindex/index.json"));
      } catch {
      }
      return { version: 1, entries: {} };
    }
    async function saveTextIndexMeta() {
      await fs2.writeFileAtomicText("textindex/index.json", JSON.stringify(textIndexMeta));
    }
    async function pruneTextIndexMeta() {
      const ids = new Set(data.documents.map((d) => d.id));
      let changed = false;
      for (const id of Object.keys(textIndexMeta.entries)) {
        if (!ids.has(id)) {
          delete textIndexMeta.entries[id];
          dropShardCache(id);
          changed = true;
        }
      }
      if (changed) await saveTextIndexMeta();
    }
    function migrateLegacyTextIndex() {
      if (!legacyMigration) {
        legacyMigration = migrateLegacyTextIndexNow().catch((err) => {
          legacyMigration = null;
          throw err;
        });
      }
      return legacyMigration;
    }
    async function migrateLegacyTextIndexNow() {
      if (!await fs2.exists("textindex.json")) return;
      let old;
      try {
        old = JSON.parse(await fs2.readFileText("textindex.json"));
      } catch (err) {
        if (!(err instanceof SyntaxError)) throw err;
        try {
          await fs2.rename("textindex.json", await nextCorruptName("textindex.json"));
        } catch {
        }
        return;
      }
      for (const [id, e] of Object.entries(old || {})) {
        try {
          assertDocumentId(id);
        } catch {
          continue;
        }
        if (!e || !Array.isArray(e.pages)) continue;
        if (!await fs2.exists(`textindex/${id}.json`)) await writeShard(id, e);
        if (!textIndexMeta.entries[id]) {
          textIndexMeta.entries[id] = { ver: Number(e.ver) || void 0, failed: !!e.failed, at: e.at };
        }
      }
      await saveTextIndexMeta();
      await fs2.rename("textindex.json", "textindex.json.migrated");
    }
    async function getTextIndexStatus() {
      await migrateLegacyTextIndex();
      const out = {};
      for (const [id, e] of Object.entries(textIndexMeta.entries)) {
        out[id] = { ver: e.ver, failed: !!e.failed };
      }
      return out;
    }
    async function readShardPages(id) {
      const cached = shardCache.get(id);
      if (cached) return { status: "ok", pages: cached.pages };
      let raw;
      try {
        raw = await fs2.readFileText(`textindex/${id}.json`);
      } catch (err) {
        if (isNotFoundError(err)) return { status: "missing" };
        throw err;
      }
      let obj;
      try {
        obj = JSON.parse(raw);
      } catch {
        return { status: "corrupt" };
      }
      if (!obj || !Array.isArray(obj.pages) || !obj.pages.every((p) => typeof p === "string")) {
        return { status: "corrupt" };
      }
      cacheShard(id, obj.pages);
      return { status: "ok", pages: obj.pages };
    }
    let latestSearchToken = 0;
    async function searchTextIndex(kw, token) {
      if (token !== void 0) latestSearchToken = Number(token) || 0;
      const needle = normalizeKeyword(kw);
      if (!needle) return {};
      if (legacyMigration) await legacyMigration.catch(() => {
      });
      else await mutate(() => migrateLegacyTextIndex());
      if (token !== void 0 && token !== latestSearchToken) return {};
      const live = new Set((committedData || data).documents.map((d) => d.id));
      const hits = {};
      const stale = [];
      const staleMeta = /* @__PURE__ */ new Map();
      const ids = Object.keys(textIndexMeta.entries).filter((id) => live.has(id) && !textIndexMeta.entries[id].failed);
      for (let i = 0; i < ids.length; i++) {
        if (token !== void 0 && token !== latestSearchToken) return {};
        const id = ids[i];
        let shard;
        try {
          shard = await readShardPages(id);
        } catch {
          continue;
        }
        if (token !== void 0 && token !== latestSearchToken) return {};
        if (shard.status === "ok") {
          const pages = shard.pages;
          for (let n = 0; n < pages.length; n++) {
            if (pages[n].includes(needle)) {
              hits[id] = n + 1;
              break;
            }
          }
        } else {
          stale.push({ id, reason: shard.status });
          staleMeta.set(id, textIndexMeta.entries[id]);
        }
        if ((i & 15) === 15) {
          await new Promise((r) => setTimeout(r, 0));
          if (token !== void 0 && token !== latestSearchToken) return {};
        }
      }
      if (stale.length) {
        mutate(async () => {
          let changed = false;
          for (const { id, reason } of stale) {
            if (textIndexMeta.entries[id] !== staleMeta.get(id)) continue;
            if (reason === "missing") {
              if (await fs2.exists(`textindex/${id}.json`)) continue;
            } else {
              await fs2.rm(`textindex/${id}.json`);
            }
            delete textIndexMeta.entries[id];
            dropShardCache(id);
            changed = true;
          }
          if (changed) await saveTextIndexMeta();
          return true;
        }).catch(() => {
        });
      }
      return hits;
    }
    async function setTextIndex(id, payload) {
      findDoc(id);
      await migrateLegacyTextIndex();
      const entry = {
        pages: Array.isArray(payload && payload.pages) ? payload.pages.map(String) : [],
        failed: !!(payload && payload.failed),
        ver: Number(payload && payload.ver) || void 0,
        at: now().toISOString()
      };
      await writeShard(id, entry);
      textIndexMeta.entries[id] = { ver: entry.ver, failed: entry.failed, at: entry.at };
      await saveTextIndexMeta();
      dropShardCache(id);
      return true;
    }
    const APP_FILE_RE = import_library_shared.default.APP_FILE_RE;
    const APP_TMP_RE = import_library_shared.default.APP_TMP_RE;
    const APP_STAGING_RE = /^\.incoming-[0-9a-f-]{36}\.pdf$/i;
    async function sweepOrphans() {
      await fs2.rm("library.json.tmp");
      await fs2.rm("textindex/index.json.tmp");
      await fs2.rm("cleanup-queue.json.tmp");
      for (const [dir, test] of [
        ["covers", (n) => n.endsWith(".jpg.tmp")],
        ["annotations", (n) => n.endsWith(".json.tmp")],
        ["links", (n) => n.endsWith(".json.tmp")],
        ["notes", (n) => n.endsWith(".md.tmp")]
      ]) {
        let entries;
        try {
          entries = await fs2.readdir(dir);
        } catch {
          continue;
        }
        for (const e of entries) {
          if (test(e.name)) await fs2.rm(`${dir}/${e.name}`);
        }
      }
      let noteDirs = [];
      try {
        noteDirs = await fs2.readdir("notes");
      } catch {
      }
      for (const d of noteDirs) {
        if (d.type !== "directory") continue;
        let subs = [];
        try {
          subs = await fs2.readdir(`notes/${d.name}`);
        } catch {
          continue;
        }
        for (const f2 of subs) {
          if (f2.name.endsWith(".md.tmp")) await fs2.rm(`notes/${d.name}/${f2.name}`);
        }
      }
      let staged = [];
      try {
        staged = await fs2.readdir("files");
      } catch {
      }
      for (const e of staged) {
        if (APP_STAGING_RE.test(e.name)) await fs2.rm(`files/${e.name}`);
      }
      let shards = [];
      try {
        shards = await fs2.readdir("textindex");
      } catch {
      }
      for (const e of shards) {
        if (APP_TMP_RE.test(e.name)) await fs2.rm(`textindex/${e.name}`);
      }
      if (!data.documents.length) return;
      const ids = new Set(data.documents.map((d) => d.id.toLowerCase()));
      for (const sub of ["covers"]) {
        let entries;
        try {
          entries = await fs2.readdir(sub);
        } catch {
          continue;
        }
        for (const e of entries) {
          const m = APP_FILE_RE.exec(e.name);
          if (!m || ids.has(m[1].toLowerCase())) continue;
          await fs2.rm(`${sub}/${e.name}`);
        }
      }
    }
    async function addCategory(name, parentId = null) {
      const trimmed = String(name || "").trim();
      if (!trimmed) throw new Error("\u5206\u7C7B\u540D\u4E0D\u80FD\u4E3A\u7A7A");
      if (parentId != null && !data.categories.some((c) => c.id === parentId)) throw new Error("\u7236\u5206\u7C7B\u4E0D\u5B58\u5728");
      if (data.categories.some((c) => c.name === trimmed)) throw new Error(`\u5206\u7C7B\u5DF2\u5B58\u5728: ${trimmed}`);
      const cat = { id: randomUUID2(), name: trimmed, parentId: parentId || null };
      data.categories.push(cat);
      await save();
      return cat;
    }
    async function moveCategory(id, parentId) {
      const { cat, target } = import_library_shared.default.assertMoveCategory(data.categories, id, parentId);
      if (cat.parentId === target) return cat;
      cat.parentId = target;
      await save();
      return cat;
    }
    async function renameCategory(id, name) {
      const cat = data.categories.find((c) => c.id === id);
      if (!cat) throw new Error(`\u5206\u7C7B\u4E0D\u5B58\u5728: ${id}`);
      const trimmed = String(name || "").trim();
      if (!trimmed) throw new Error("\u5206\u7C7B\u540D\u4E0D\u80FD\u4E3A\u7A7A");
      if (data.categories.some((c) => c.id !== id && c.name === trimmed)) throw new Error(`\u5206\u7C7B\u5DF2\u5B58\u5728: ${trimmed}`);
      cat.name = trimmed;
      await save();
      return cat;
    }
    async function removeCategory(id) {
      const cat = data.categories.find((c) => c.id === id);
      if (!cat) throw new Error(`\u5206\u7C7B\u4E0D\u5B58\u5728: ${id}`);
      const parentId = cat.parentId || null;
      data.categories.forEach((c) => {
        if (c.parentId === id) c.parentId = parentId;
      });
      data.documents.forEach((d) => {
        if (d.categoryId === id) d.categoryId = parentId;
      });
      for (const s2 of data.smartShelves || []) {
        if (s2.filters && s2.filters.categoryId === id) s2.filters.categoryId = parentId;
      }
      data.categories = data.categories.filter((c) => c.id !== id);
      await save();
      return true;
    }
    async function addTag(name) {
      const trimmed = String(name || "").trim();
      if (!trimmed) throw new Error("\u6807\u7B7E\u540D\u4E0D\u80FD\u4E3A\u7A7A");
      const existed = data.tags.find((t) => t.name === trimmed);
      if (existed) return existed;
      const tag = { id: randomUUID2(), name: trimmed };
      data.tags.push(tag);
      await save();
      return tag;
    }
    async function removeTag(id) {
      data.documents.forEach((d) => {
        if (Array.isArray(d.tagIds)) d.tagIds = d.tagIds.filter((t) => t !== id);
      });
      data.tags = data.tags.filter((t) => t.id !== id);
      for (const s2 of data.smartShelves || []) {
        if (s2.filters && s2.filters.tagId === id) delete s2.filters.tagId;
      }
      await save();
      return true;
    }
    async function addSmartShelf(name, filters) {
      const trimmed = String(name || "").trim();
      if (!trimmed) throw new Error("\u6536\u85CF\u5939\u540D\u79F0\u4E0D\u80FD\u4E3A\u7A7A");
      if (data.smartShelves.some((s2) => s2.name === trimmed)) throw new Error(`\u6536\u85CF\u5939\u5DF2\u5B58\u5728: ${trimmed}`);
      const clean = {};
      if (filters && filters.categoryId !== void 0) clean.categoryId = filters.categoryId;
      if (filters && filters.tagId) clean.tagId = filters.tagId;
      if (filters && filters.keyword) clean.keyword = filters.keyword;
      if (!Object.keys(clean).length) throw new Error("\u5F53\u524D\u6CA1\u6709\u53EF\u4FDD\u5B58\u7684\u7B5B\u9009\u6761\u4EF6");
      const shelf = { id: randomUUID2(), name: trimmed, filters: clean };
      data.smartShelves.push(shelf);
      await save();
      return shelf;
    }
    async function renameSmartShelf(id, name) {
      const shelf = data.smartShelves.find((s2) => s2.id === id);
      if (!shelf) throw new Error(`\u6536\u85CF\u5939\u4E0D\u5B58\u5728: ${id}`);
      const trimmed = String(name || "").trim();
      if (!trimmed) throw new Error("\u6536\u85CF\u5939\u540D\u79F0\u4E0D\u80FD\u4E3A\u7A7A");
      if (data.smartShelves.some((s2) => s2.id !== id && s2.name === trimmed)) throw new Error(`\u6536\u85CF\u5939\u5DF2\u5B58\u5728: ${trimmed}`);
      shelf.name = trimmed;
      await save();
      return shelf;
    }
    async function removeSmartShelf(id) {
      data.smartShelves = data.smartShelves.filter((s2) => s2.id !== id);
      await save();
      return true;
    }
    const MOBILE_DIAL_SOUNDS = ["mechanical", "classic", "paper"];
    async function updateSettings(patch) {
      if (typeof data.settings !== "object" || data.settings === null || Array.isArray(data.settings)) data.settings = {};
      const safePatch = patch && typeof patch === "object" ? patch : {};
      let changed = import_library_shared.default.applySettingsPatch(data.settings, safePatch);
      if (!import_library_shared.default.SETTINGS_ENUMS?.dialSound && "dialSound" in safePatch && MOBILE_DIAL_SOUNDS.includes(safePatch.dialSound) && data.settings.dialSound !== safePatch.dialSound) {
        data.settings.dialSound = safePatch.dialSound;
        changed = true;
      }
      if (changed) await save();
      return structuredClone(data.settings);
    }
    return {
      init,
      getData,
      hasDocument,
      getDocument,
      getSettings,
      hasCategory,
      getStartupNotice,
      importFile,
      importWith,
      importVia,
      updateDoc: mutator(updateDoc),
      updateDocs: mutator(updateDocs),
      removeDoc: mutator(removeDoc),
      removeDocs: mutator(removeDocs),
      readFileBuffer,
      markOpened: mutator(markOpened),
      getOpenStats,
      setProgress: mutator(setProgress),
      setCover: mutator(setCover),
      getCoverDataUrl,
      getTextIndexStatus: mutator(getTextIndexStatus),
      setTextIndex: mutator(setTextIndex),
      searchTextIndex,
      addCategory: mutator(addCategory),
      renameCategory: mutator(renameCategory),
      moveCategory: mutator(moveCategory),
      removeCategory: mutator(removeCategory),
      addTag: mutator(addTag),
      removeTag: mutator(removeTag),
      addSmartShelf: mutator(addSmartShelf),
      renameSmartShelf: mutator(renameSmartShelf),
      removeSmartShelf: mutator(removeSmartShelf),
      updateSettings: mutator(updateSettings)
    };
  }

  // bridge/doc-id.mjs
  function checkDocId(docId) {
    const s2 = String(docId || "");
    if (!/^[A-Za-z0-9-]{1,64}$/.test(s2)) throw new Error("\u975E\u6CD5\u6587\u6863\u6807\u8BC6");
    return s2;
  }

  // bridge/notes-core.mjs
  function createNotes({ fs: fs2, now = () => /* @__PURE__ */ new Date(), isAlive }) {
    function docDir(docId) {
      return `notes/${checkDocId(docId)}`;
    }
    function noteNameOk(name) {
      const s2 = String(name || "");
      return !!s2 && s2.length <= 120 && s2 === s2.trim() && !/[\\/:*?"<>|]/.test(s2) && !s2.startsWith(".") && /\.md$/i.test(s2);
    }
    function notePath(docId, file) {
      const name = String(file || "");
      if (!noteNameOk(name)) throw new Error("\u975E\u6CD5\u7B14\u8BB0\u6587\u4EF6\u540D");
      return `${docDir(docId)}/${name}`;
    }
    async function list(docId) {
      const dir = docDir(docId);
      let entries;
      try {
        entries = await fs2.readdir(dir);
      } catch (e) {
        if (isNotFoundError(e)) return { notes: [] };
        throw e;
      }
      const notes2 = [];
      for (const ent of entries) {
        if (ent.type === "directory" || !noteNameOk(ent.name)) continue;
        let mtime = Number.isFinite(ent.mtime) ? ent.mtime : null;
        let ctime = Number.isFinite(ent.ctime) ? ent.ctime : null;
        let size = Number.isFinite(ent.size) ? ent.size : 0;
        if (mtime == null) {
          try {
            const st = await fs2.stat(`${dir}/${ent.name}`);
            mtime = st.mtime;
            ctime = st.ctime ?? st.mtime;
            size = st.size;
          } catch {
          }
        }
        notes2.push({
          file: ent.name,
          mtime: mtime != null ? new Date(mtime).toISOString() : null,
          birth: (ctime ?? mtime) != null ? new Date(ctime ?? mtime).toISOString() : null,
          size
        });
      }
      notes2.sort((a, b) => new Date(b.mtime || 0) - new Date(a.mtime || 0));
      return { notes: notes2 };
    }
    const createQ = createSerialQueue();
    function create(docId, payload = {}) {
      return createQ.run(() => createLocked(docId, payload));
    }
    async function createLocked(docId, payload = {}) {
      if (isAlive && !isAlive(docId)) return null;
      const dir = docDir(docId);
      await fs2.mkdirp(dir);
      const t = now();
      const p = (n2) => String(n2).padStart(2, "0");
      const date = `${t.getFullYear()}-${p(t.getMonth() + 1)}-${p(t.getDate())}`;
      const hm = `${p(t.getHours())}:${p(t.getMinutes())}`;
      const stamp = `${date} ${p(t.getHours())}.${p(t.getMinutes())}.${p(t.getSeconds())}`;
      let file = `${stamp}.md`;
      let n = 2;
      while (await fs2.exists(`${dir}/${file}`)) file = `${stamp} (${n++}).md`;
      const lines = [
        `# \u300A${String(payload.title || "\u672A\u547D\u540D")}\u300B\u7B14\u8BB0`,
        "",
        `- \u521B\u5EFA\uFF1A${date} ${hm}`
      ];
      const page = Math.floor(Number(payload.page));
      const total = Math.floor(Number(payload.total));
      if (Number.isFinite(page) && Number.isFinite(total) && page >= 1 && total >= 1) {
        lines.push(`- \u4F4D\u7F6E\uFF1A\u7B2C ${Math.min(page, total)} / ${total} \u9875`);
      }
      lines.push("", "");
      await fs2.writeFileAtomicText(notePath(docId, file), lines.join("\n"));
      return { file };
    }
    async function read(docId, file) {
      const p = notePath(docId, file);
      if (!await fs2.exists(p)) throw new Error("\u7B14\u8BB0\u6587\u4EF6\u4E0D\u5B58\u5728");
      return fs2.readFileText(p);
    }
    function write(docId, file, text) {
      return createQ.run(async () => {
        if (isAlive && !isAlive(docId)) return false;
        const p = notePath(docId, file);
        if (!await fs2.exists(p)) throw new Error("\u7B14\u8BB0\u6587\u4EF6\u4E0D\u5B58\u5728");
        await fs2.writeFileAtomicText(p, String(text ?? ""));
        return true;
      });
    }
    function trash(docId, file) {
      return createQ.run(async () => {
        const p = notePath(docId, file);
        if (await fs2.exists(p)) {
          if (!await fs2.rm(p)) throw new Error("\u5220\u9664\u5931\u8D25\uFF08\u6587\u4EF6\u53EF\u80FD\u88AB\u5360\u7528\uFF09");
        }
        return true;
      });
    }
    return { list, create, read, write, trash, settled: () => createQ.settled() };
  }

  // bridge/sidecar-json.mjs
  async function readSidecarJson({ fs: fs2, path, dir, docId, label, empty, validate }) {
    if (!await fs2.exists(path)) return empty();
    const raw = await fs2.readFileText(path);
    try {
      const data = JSON.parse(raw);
      validate(data);
      return data;
    } catch (err) {
      if (err && err.futureVersion) throw err;
      let n = 1;
      while (await fs2.exists(`${dir}/${docId}.corrupt-${n}.json`)) n++;
      const archive = `${dir}/${docId}.corrupt-${n}.json`;
      let archived = false;
      try {
        await fs2.rename(path, archive);
        archived = true;
      } catch {
        try {
          await fs2.writeText(archive, raw);
          archived = true;
          await fs2.rm(path);
        } catch {
        }
      }
      return {
        ...empty(),
        notice: archived ? `\u8FD9\u672C\u4E66\u7684${label}\u6570\u636E\u635F\u574F\uFF0C\u5DF2\u91CD\u7F6E\uFF1B\u539F\u6587\u4EF6\u4FDD\u7559\u4E3A\u8D44\u6599\u5E93\u5185 ${dir} \u4E0B\u7684 .corrupt \u5907\u4EFD\u3002` : `\u8FD9\u672C\u4E66\u7684${label}\u6570\u636E\u635F\u574F\uFF0C\u5DF2\u91CD\u7F6E\uFF1B\u539F\u6587\u4EF6\u7559\u6863\u5931\u8D25\uFF08\u6587\u4EF6\u53EF\u80FD\u88AB\u5360\u7528\uFF09\uFF0C\u518D\u6B21\u5199\u5165\u5C06\u8986\u76D6\u635F\u574F\u6587\u4EF6\u3002`
      };
    }
  }

  // bridge/stroke-schema.mjs
  function validateStroke(s2) {
    if (!s2 || typeof s2 !== "object" || Array.isArray(s2)) throw new Error("\u975E\u6CD5\u7B14\u8FF9");
    if (s2.tool !== "pen" && s2.tool !== "hl") throw new Error("\u975E\u6CD5\u7B14\u8FF9\u5DE5\u5177");
    if (typeof s2.color !== "string" || !s2.color) throw new Error("\u975E\u6CD5\u7B14\u8FF9\u989C\u8272");
    if (!(Number.isFinite(s2.width) && s2.width > 0)) throw new Error("\u975E\u6CD5\u7B14\u8FF9\u5BBD\u5EA6");
    if (s2.pressure !== 0 && s2.pressure !== 1) throw new Error("\u975E\u6CD5\u538B\u611F\u6807\u8BB0");
    if (s2.pressureCurve !== void 0 && (s2.tool !== "pen" || s2.pressure !== 1 || !Number.isSafeInteger(s2.pressureCurve) || s2.pressureCurve < 1)) {
      throw new Error("\u975E\u6CD5\u538B\u611F\u66F2\u7EBF");
    }
    if (s2.stabilizer !== void 0 && (!Number.isInteger(s2.stabilizer) || s2.stabilizer < 0 || s2.stabilizer > 100)) {
      throw new Error("\u975E\u6CD5\u7A33\u5B9A\u5668\u5F3A\u5EA6");
    }
    if (s2.stabilizerScale !== void 0 && (!Number.isFinite(s2.stabilizerScale) || s2.stabilizerScale < 0 || s2.stabilizerScale > 1)) {
      throw new Error("\u975E\u6CD5\u7A33\u5B9A\u5668\u5C3A\u5EA6");
    }
    if (!Array.isArray(s2.pts)) throw new Error("\u975E\u6CD5\u70B9\u96C6");
  }

  // bridge/annotations-core.mjs
  function createAnnotations({ fs: fs2, isAlive }) {
    function docFile(docId) {
      return `annotations/${checkDocId(docId)}.json`;
    }
    function validate(data) {
      if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("\u975E\u6CD5\u6807\u6CE8\u6570\u636E");
      if (data.version !== 1) {
        const err = new Error("\u4E0D\u652F\u6301\u7684\u6807\u6CE8\u6570\u636E\u7248\u672C");
        if (Number.isInteger(data.version) && data.version > 1) {
          err.futureVersion = true;
          err.message = `\u6807\u6CE8\u6570\u636E\u7248\u672C ${data.version} \u9AD8\u4E8E\u672C\u5E94\u7528\u652F\u6301\uFF081\uFF09\uFF0C\u5DF2\u505C\u6B62\u8BFB\u5199\u4EE5\u4FDD\u62A4\u6570\u636E`;
        }
        throw err;
      }
      if (!data.pages || typeof data.pages !== "object" || Array.isArray(data.pages)) throw new Error("\u975E\u6CD5\u6807\u6CE8\u9875\u8868");
      for (const key of Object.keys(data.pages)) {
        if (!/^\d{1,5}$/.test(key) || Number(key) < 1) throw new Error("\u975E\u6CD5\u9875\u7801\u952E");
        const page = data.pages[key];
        if (!page || typeof page !== "object" || Array.isArray(page)) throw new Error("\u975E\u6CD5\u9875\u6570\u636E");
        if (!(Number.isFinite(page.w) && page.w > 0) || !(Number.isFinite(page.h) && page.h > 0)) throw new Error("\u975E\u6CD5\u9875\u5C3A\u5BF8");
        if (!Array.isArray(page.strokes)) throw new Error("\u975E\u6CD5\u7B14\u8FF9\u5217\u8868");
        for (const s2 of page.strokes) validateStroke(s2);
      }
    }
    const writeQ = createSerialQueue();
    const emptyData = () => ({ version: 1, pages: {} });
    function read(docId) {
      return writeQ.run(() => readSidecarJson({
        fs: fs2,
        path: docFile(docId),
        dir: "annotations",
        docId,
        label: "\u624B\u5199\u6807\u6CE8",
        empty: emptyData,
        validate
      }));
    }
    async function write(docId, data) {
      validate(data);
      const snapshot = JSON.parse(JSON.stringify(data));
      return writeQ.run(async () => {
        if (isAlive && !isAlive(docId)) return false;
        return writeLocked(docId, snapshot);
      });
    }
    async function writeLocked(docId, data) {
      const p = docFile(docId);
      const pages = {};
      for (const key of Object.keys(data.pages)) {
        if (data.pages[key].strokes.length) pages[key] = data.pages[key];
      }
      if (!Object.keys(pages).length) {
        if (!await fs2.rm(p)) throw new Error("\u5220\u9664\u6807\u6CE8\u6587\u4EF6\u5931\u8D25\uFF08\u6587\u4EF6\u53EF\u80FD\u88AB\u5360\u7528\uFF09");
        return true;
      }
      await fs2.mkdirp("annotations");
      await fs2.writeFileAtomicText(p, JSON.stringify({ version: 1, pages }));
      return true;
    }
    return { read, write, settled: () => writeQ.settled() };
  }

  // bridge/links-core.mjs
  function createLinks({ fs: fs2, isAlive }) {
    function docFile(docId) {
      return `links/${checkDocId(docId)}.json`;
    }
    function checkFile(file) {
      const name = String(file || "");
      if (!name || name.length > 120 || name !== name.trim() || name.startsWith(".") || /[\\/:*?"<>|]/.test(name) || !name.toLowerCase().endsWith(".md")) {
        throw new Error("\u975E\u6CD5\u8BB0\u5F55\u6587\u4EF6\u540D");
      }
      return name;
    }
    function validateSummary(s2) {
      if (!s2 || typeof s2 !== "object" || Array.isArray(s2)) throw new Error("\u975E\u6CD5\u7AE0\u951A\u70B9");
      if (!Number.isInteger(s2.page) || s2.page < 1) throw new Error("\u975E\u6CD5\u7AE0\u951A\u70B9\u9875\u7801");
      if (typeof s2.chapter !== "string" || !s2.chapter.trim()) throw new Error("\u975E\u6CD5\u7AE0\u540D");
    }
    function validateEntry(file, entry) {
      checkFile(file);
      if (!entry || typeof entry !== "object" || Array.isArray(entry)) throw new Error("\u975E\u6CD5\u951A\u70B9\u6761\u76EE");
      if (!Array.isArray(entry.excerpts)) throw new Error("\u975E\u6CD5\u6458\u5F55\u8868");
      if (entry.summary != null) validateSummary(entry.summary);
      if (!entry.excerpts.length && !entry.summary) throw new Error("\u951A\u70B9\u6761\u76EE\u9700\u81F3\u5C11\u4E00\u5904\u6458\u5F55\u6216\u7AE0\u951A\u70B9");
      for (const e of entry.excerpts) {
        if (!e || typeof e !== "object") throw new Error("\u975E\u6CD5\u6458\u5F55");
        if (!Number.isInteger(e.page) || e.page < 1) throw new Error("\u975E\u6CD5\u6458\u5F55\u9875\u7801");
        if (typeof e.text !== "string" || !e.text.trim()) throw new Error("\u975E\u6CD5\u6458\u5F55\u6587\u672C");
        if (e.hint != null && (typeof e.hint !== "object" || !Number.isInteger(e.hint.item) || !Number.isInteger(e.hint.char))) {
          throw new Error("\u975E\u6CD5\u5B9A\u4F4D\u63D0\u793A");
        }
        if (e.color != null && (!Number.isInteger(e.color) || e.color < 0 || e.color >= LINK_COLOR_COUNT)) {
          throw new Error("\u975E\u6CD5\u6458\u5F55\u989C\u8272");
        }
      }
      if (entry.body0 != null && (typeof entry.body0 !== "string" || entry.body0.length > 80)) {
        throw new Error("\u975E\u6CD5\u6B63\u6587\u5FEB\u7167");
      }
    }
    function validate(data) {
      if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("\u975E\u6CD5\u94FE\u63A5\u6570\u636E");
      if (data.version !== 1 && data.version !== 2) {
        const err = new Error("\u4E0D\u652F\u6301\u7684\u94FE\u63A5\u6570\u636E\u7248\u672C");
        if (Number.isInteger(data.version) && data.version > 2) {
          err.futureVersion = true;
          err.message = `\u94FE\u63A5\u6570\u636E\u7248\u672C ${data.version} \u9AD8\u4E8E\u672C\u5E94\u7528\u652F\u6301\uFF082\uFF09\uFF0C\u5DF2\u505C\u6B62\u8BFB\u5199\u4EE5\u4FDD\u62A4\u6570\u636E`;
        }
        throw err;
      }
      if (!data.records || typeof data.records !== "object" || Array.isArray(data.records)) throw new Error("\u975E\u6CD5\u8BB0\u5F55\u8868");
      for (const [file, entry] of Object.entries(data.records)) validateEntry(file, entry);
    }
    const emptyData = () => ({ version: 2, records: {} });
    function loadValidated(docId) {
      return readSidecarJson({
        fs: fs2,
        path: docFile(docId),
        dir: "links",
        docId,
        label: "\u6458\u5F55\u94FE\u63A5",
        empty: emptyData,
        validate
      });
    }
    const writeQ = createSerialQueue();
    function read(docId) {
      return writeQ.run(() => loadValidated(docId));
    }
    const resolveValidFiles = async (v) => typeof v === "function" ? new Set(await v()) : v;
    function pruneOrphans(docId, validFiles) {
      return writeQ.run(async () => (await pruneLocked(docId, await resolveValidFiles(validFiles))).pruned);
    }
    function readPruned(docId, validFiles) {
      return writeQ.run(async () => (await pruneLocked(docId, await resolveValidFiles(validFiles))).data);
    }
    async function pruneLocked(docId, validFiles) {
      const data = await loadValidated(docId);
      let pruned = false;
      for (const key of Object.keys(data.records)) {
        if (!validFiles.has(key)) {
          delete data.records[key];
          pruned = true;
        }
      }
      if (pruned) await writeLocked(docId, data);
      return { data, pruned };
    }
    async function writeLocked(docId, data) {
      const p = docFile(docId);
      const records = {};
      for (const [file, entry] of Object.entries(data.records)) {
        if (entry.excerpts.length || entry.summary) records[file] = entry;
      }
      if (!Object.keys(records).length) {
        if (!await fs2.rm(p)) throw new Error("\u5220\u9664\u94FE\u63A5\u6587\u4EF6\u5931\u8D25\uFF08\u6587\u4EF6\u53EF\u80FD\u88AB\u5360\u7528\uFF09");
        return true;
      }
      await fs2.mkdirp("links");
      await fs2.writeFileAtomicText(p, JSON.stringify({ version: 2, records }));
      return true;
    }
    function mutate(docId, fn) {
      return writeQ.run(async () => {
        if (isAlive && !isAlive(docId)) return false;
        const data = await loadValidated(docId);
        fn(data);
        return writeLocked(docId, data);
      });
    }
    async function setEntry(docId, file, entry) {
      if (entry == null) return removeEntry(docId, file);
      validateEntry(file, entry);
      return mutate(docId, (d) => {
        d.records[file] = JSON.parse(JSON.stringify(entry));
      });
    }
    async function removeEntry(docId, file) {
      checkFile(file);
      return mutate(docId, (d) => {
        delete d.records[file];
      });
    }
    return { read, readPruned, pruneOrphans, setEntry, removeEntry, settled: () => writeQ.settled() };
  }

  // mobile-web/js/mobile/board-title.mjs
  var BOARD_TITLE_MAX = 80;
  var DEFAULT_BOARD_TITLE = "\u672A\u547D\u540D\u753B\u677F";
  function normalizeBoardTitle(title) {
    const t = String(title ?? "").trim().slice(0, BOARD_TITLE_MAX);
    return t || DEFAULT_BOARD_TITLE;
  }
  function hasBoardTitleConflict(title, boards2, excludeId = null) {
    const target = normalizeBoardTitle(title).toLowerCase();
    const list = Array.isArray(boards2) ? boards2 : [];
    for (const b of list) {
      if (!b || b.id === excludeId) continue;
      if (normalizeBoardTitle(b.title).toLowerCase() === target) return true;
    }
    return false;
  }
  function dedupeBoardTitle(title, boards2, excludeId = null) {
    const desired = normalizeBoardTitle(title);
    if (!hasBoardTitleConflict(desired, boards2, excludeId)) return desired;
    const stripped = desired.replace(/\s*\(\d+\)$/, "").trim();
    const base = stripped || desired;
    for (let n = 2; ; n++) {
      const suffix = ` (${n})`;
      const headMax = Math.max(1, BOARD_TITLE_MAX - suffix.length);
      const cand = base.slice(0, headMax).trimEnd() + suffix;
      if (!hasBoardTitleConflict(cand, boards2, excludeId)) return cand;
    }
  }

  // bridge/boards-core.mjs
  var BOARD_PATTERNS = Object.freeze(["blank", "lined", "grid", "dot", "cornell"]);
  var BOARD_PAPERS = Object.freeze(["white", "ivory", "green", "slate"]);
  var BOARD_SPACINGS = Object.freeze([18, 24, 32]);
  var MAX_BOARD_PAGES = 200;
  var MAX_PAGE_STROKES = 2e4;
  var BOARD_UUID_JSON_RE = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.json$/i;
  var DEFAULT_BG = Object.freeze({ pattern: "dot", paper: "ivory", spacing: 24 });
  var DEFAULT_SIZE = Object.freeze({ w: 1e3, h: 1414 });
  function createBoards({ fs: fs2, randomUUID: randomUUID2, now = () => /* @__PURE__ */ new Date() }) {
    const q = createSerialQueue();
    let sweptTmp = false;
    function boardPath(id) {
      return `boards/${checkDocId(id)}.json`;
    }
    function thumbPath(id) {
      return `boards/${checkDocId(id)}.thumb.jpg`;
    }
    function normalizeTitle(title) {
      return normalizeBoardTitle(title);
    }
    function validateBg(bg) {
      if (!bg || typeof bg !== "object" || Array.isArray(bg)) throw new Error("\u975E\u6CD5\u753B\u677F\u80CC\u666F");
      if (!BOARD_PATTERNS.includes(bg.pattern)) throw new Error("\u4E0D\u652F\u6301\u7684\u753B\u677F\u7EB9\u6837");
      if (!BOARD_PAPERS.includes(bg.paper)) throw new Error("\u4E0D\u652F\u6301\u7684\u753B\u677F\u7EB8\u8272");
      if (!BOARD_SPACINGS.includes(bg.spacing)) throw new Error("\u4E0D\u652F\u6301\u7684\u753B\u677F\u95F4\u8DDD");
    }
    function validateSize(size) {
      if (!size || typeof size !== "object" || Array.isArray(size)) throw new Error("\u975E\u6CD5\u753B\u677F\u5C3A\u5BF8");
      if (!(Number.isFinite(size.w) && size.w > 0) || !(Number.isFinite(size.h) && size.h > 0)) {
        throw new Error("\u975E\u6CD5\u753B\u677F\u5BBD\u9AD8");
      }
    }
    function validateOrigin(origin) {
      if (origin == null) return;
      if (typeof origin !== "object" || Array.isArray(origin)) throw new Error("\u975E\u6CD5\u753B\u677F\u6765\u6E90");
      if (typeof origin.docId !== "string" || !origin.docId.trim()) throw new Error("\u975E\u6CD5\u6765\u6E90\u6587\u6863");
      if (typeof origin.docTitle !== "string") throw new Error("\u975E\u6CD5\u6765\u6E90\u4E66\u540D");
      if (!Number.isInteger(origin.page) || origin.page < 1) throw new Error("\u975E\u6CD5\u6765\u6E90\u9875\u7801");
    }
    function validatePages(pages) {
      if (!Array.isArray(pages) || !pages.length) throw new Error("\u753B\u677F\u81F3\u5C11\u5305\u542B\u4E00\u9875");
      if (pages.length > MAX_BOARD_PAGES) throw new Error(`\u753B\u677F\u9875\u6570\u8D85\u51FA\u4E0A\u9650\uFF08${MAX_BOARD_PAGES}\uFF09`);
      for (const p of pages) {
        if (!p || typeof p !== "object" || Array.isArray(p)) throw new Error("\u975E\u6CD5\u753B\u677F\u9875");
        if (!Array.isArray(p.strokes)) throw new Error("\u975E\u6CD5\u753B\u677F\u7B14\u8FF9\u8868");
        if (p.strokes.length > MAX_PAGE_STROKES) throw new Error(`\u5355\u9875\u7B14\u8FF9\u8D85\u51FA\u4E0A\u9650\uFF08${MAX_PAGE_STROKES}\uFF09`);
        for (const s2 of p.strokes) validateStroke(s2);
      }
    }
    function validateBoard(data) {
      if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("\u975E\u6CD5\u753B\u677F\u6570\u636E");
      if (data.version !== 1) {
        const err = new Error("\u4E0D\u652F\u6301\u7684\u753B\u677F\u6570\u636E\u7248\u672C");
        if (Number.isInteger(data.version) && data.version > 1) {
          err.futureVersion = true;
          err.message = `\u753B\u677F\u6570\u636E\u7248\u672C ${data.version} \u9AD8\u4E8E\u672C\u5E94\u7528\u652F\u6301\uFF081\uFF09\uFF0C\u5DF2\u505C\u6B62\u8BFB\u5199\u4EE5\u4FDD\u62A4\u6570\u636E`;
        }
        throw err;
      }
      checkDocId(data.id);
      if (typeof data.title !== "string") throw new Error("\u975E\u6CD5\u753B\u677F\u6807\u9898");
      if (typeof data.createdAt !== "string" || typeof data.updatedAt !== "string") throw new Error("\u975E\u6CD5\u753B\u677F\u65F6\u95F4");
      validateBg(data.bg);
      validateSize(data.size);
      validateOrigin(data.origin);
      validatePages(data.pages);
    }
    function validateScratch(data) {
      if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("\u975E\u6CD5\u8349\u7A3F\u6570\u636E");
      if (data.version !== 1) {
        const err = new Error("\u4E0D\u652F\u6301\u7684\u8349\u7A3F\u6570\u636E\u7248\u672C");
        if (Number.isInteger(data.version) && data.version > 1) {
          err.futureVersion = true;
          err.message = `\u8349\u7A3F\u6570\u636E\u7248\u672C ${data.version} \u9AD8\u4E8E\u672C\u5E94\u7528\u652F\u6301\uFF081\uFF09\uFF0C\u5DF2\u505C\u6B62\u8BFB\u5199\u4EE5\u4FDD\u62A4\u6570\u636E`;
        }
        throw err;
      }
      validateBg(data.bg);
      validateSize(data.size);
      if (!Array.isArray(data.strokes)) throw new Error("\u975E\u6CD5\u8349\u7A3F\u7B14\u8FF9\u8868");
      if (data.strokes.length > MAX_PAGE_STROKES) throw new Error(`\u8349\u7A3F\u7B14\u8FF9\u8D85\u51FA\u4E0A\u9650\uFF08${MAX_PAGE_STROKES}\uFF09`);
      for (const s2 of data.strokes) validateStroke(s2);
    }
    function validateIndex(data) {
      if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("\u975E\u6CD5\u753B\u677F\u7D22\u5F15");
      if (data.version !== 1) {
        const err = new Error("\u4E0D\u652F\u6301\u7684\u753B\u677F\u7D22\u5F15\u7248\u672C");
        if (Number.isInteger(data.version) && data.version > 1) {
          err.futureVersion = true;
          err.message = `\u753B\u677F\u7D22\u5F15\u7248\u672C ${data.version} \u9AD8\u4E8E\u672C\u5E94\u7528\u652F\u6301\uFF081\uFF09\uFF0C\u5DF2\u505C\u6B62\u8BFB\u5199\u4EE5\u4FDD\u62A4\u6570\u636E`;
        }
        throw err;
      }
      if (!Array.isArray(data.boards)) throw new Error("\u975E\u6CD5\u753B\u677F\u7D22\u5F15\u5217\u8868");
      for (const item of data.boards) {
        if (!item || typeof item !== "object" || Array.isArray(item)) throw new Error("\u975E\u6CD5\u7D22\u5F15\u6761\u76EE");
        checkDocId(item.id);
        if (typeof item.title !== "string") throw new Error("\u975E\u6CD5\u7D22\u5F15\u6807\u9898");
        if (typeof item.createdAt !== "string" || typeof item.updatedAt !== "string") throw new Error("\u975E\u6CD5\u7D22\u5F15\u65F6\u95F4");
        validateBg(item.bg);
        validateSize(item.size);
        if (!Number.isInteger(item.pageCount) || item.pageCount < 1) throw new Error("\u975E\u6CD5\u7D22\u5F15\u9875\u6570");
        validateOrigin(item.origin);
      }
    }
    function toMeta(board) {
      const meta = {
        id: board.id,
        title: board.title,
        createdAt: board.createdAt,
        updatedAt: board.updatedAt,
        bg: { ...board.bg },
        size: { ...board.size },
        pageCount: board.pages.length
      };
      if (board.origin) {
        meta.origin = {
          docId: String(board.origin.docId),
          docTitle: String(board.origin.docTitle),
          page: board.origin.page
        };
      }
      return meta;
    }
    function sortIndex(boards2) {
      boards2.sort((a, b) => new Date(b.updatedAt || 0) - new Date(a.updatedAt || 0));
      return boards2;
    }
    async function sweepTmpOnce() {
      if (sweptTmp) return;
      let entries;
      try {
        entries = await fs2.readdir("boards");
      } catch (err) {
        if (isNotFoundError(err)) {
          sweptTmp = true;
          return;
        }
        throw err;
      }
      for (const ent of entries) {
        if (ent.type === "directory") continue;
        if (ent.name.endsWith(".json.tmp") || ent.name.endsWith(".thumb.jpg.tmp")) {
          await fs2.rm(`boards/${ent.name}`);
        }
      }
      sweptTmp = true;
    }
    async function archiveCorrupt(path, baseName, raw) {
      let n = 1;
      while (await fs2.exists(`boards/${baseName}.corrupt-${n}.json`)) n++;
      const archive = `boards/${baseName}.corrupt-${n}.json`;
      try {
        await fs2.rename(path, archive);
      } catch {
        try {
          await fs2.writeText(archive, raw);
          await fs2.rm(path);
        } catch {
        }
      }
    }
    async function rebuildIndex() {
      let entries = [];
      try {
        entries = await fs2.readdir("boards");
      } catch (err) {
        if (!isNotFoundError(err)) throw err;
        return { version: 1, boards: [] };
      }
      const items = [];
      for (const ent of entries) {
        if (ent.type === "directory") continue;
        const m = BOARD_UUID_JSON_RE.exec(ent.name);
        if (!m) continue;
        const id = m[1];
        const p = `boards/${ent.name}`;
        const raw = await fs2.readFileText(p);
        try {
          const b = JSON.parse(raw);
          validateBoard(b);
          if (b.id !== id) throw new Error("\u753B\u677F ID \u4E0D\u4E00\u81F4");
          items.push(toMeta(b));
        } catch (err) {
          if (err && err.futureVersion) continue;
          await archiveCorrupt(p, id, raw);
        }
      }
      const rebuilt = { version: 1, boards: sortIndex(items) };
      await fs2.mkdirp("boards");
      await fs2.writeFileAtomicText("boards/index.json", JSON.stringify(rebuilt));
      return rebuilt;
    }
    async function loadIndex() {
      await sweepTmpOnce();
      if (!await fs2.exists("boards/index.json")) return rebuildIndex();
      const raw = await fs2.readFileText("boards/index.json");
      try {
        const idx = JSON.parse(raw);
        validateIndex(idx);
        sortIndex(idx.boards);
        return idx;
      } catch (err) {
        if (err && err.futureVersion) throw err;
        await archiveCorrupt("boards/index.json", "index", raw);
        return rebuildIndex();
      }
    }
    async function saveIndex(idx) {
      await fs2.mkdirp("boards");
      sortIndex(idx.boards);
      await fs2.writeFileAtomicText("boards/index.json", JSON.stringify({ version: 1, boards: idx.boards }));
    }
    function upsertIndex(idx, board) {
      const meta = toMeta(board);
      const i = idx.boards.findIndex((b) => b.id === board.id);
      if (i >= 0) idx.boards[i] = meta;
      else idx.boards.push(meta);
    }
    function list() {
      return q.run(async () => {
        const idx = await loadIndex();
        return structuredClone(idx.boards);
      });
    }
    async function create(payload = {}) {
      const iso = now().toISOString();
      const id = checkDocId(randomUUID2());
      const bg = payload.bg ? {
        pattern: payload.bg.pattern,
        paper: payload.bg.paper,
        spacing: payload.bg.spacing
      } : { ...DEFAULT_BG };
      const size = payload.size ? { w: payload.size.w, h: payload.size.h } : { ...DEFAULT_SIZE };
      const pages = Array.isArray(payload.pages) && payload.pages.length ? JSON.parse(JSON.stringify(payload.pages)) : [{ strokes: [] }];
      const board = {
        version: 1,
        id,
        title: normalizeTitle(payload.title),
        createdAt: iso,
        updatedAt: iso,
        bg,
        size,
        pages
      };
      if (payload.origin != null) {
        board.origin = JSON.parse(JSON.stringify(payload.origin));
      }
      validateBoard(board);
      return q.run(async () => {
        const idx = await loadIndex();
        board.title = dedupeBoardTitle(board.title, idx.boards);
        await fs2.mkdirp("boards");
        await fs2.writeFileAtomicText(boardPath(id), JSON.stringify(board));
        upsertIndex(idx, board);
        await saveIndex(idx);
        return structuredClone(board);
      });
    }
    async function read(id) {
      const safeId = checkDocId(id);
      return q.run(async () => {
        await sweepTmpOnce();
        const p = boardPath(safeId);
        return readSidecarJson({
          fs: fs2,
          path: p,
          dir: "boards",
          docId: safeId,
          label: "\u753B\u677F",
          empty: () => ({
            version: 1,
            id: safeId,
            title: "\u672A\u547D\u540D\u753B\u677F",
            createdAt: now().toISOString(),
            updatedAt: now().toISOString(),
            bg: { ...DEFAULT_BG },
            size: { ...DEFAULT_SIZE },
            pages: [{ strokes: [] }],
            missing: true
          }),
          validate: validateBoard
        });
      });
    }
    async function write(id, board) {
      const safeId = checkDocId(id);
      const snap = JSON.parse(JSON.stringify(board));
      snap.id = safeId;
      snap.version = 1;
      snap.title = normalizeTitle(snap.title);
      snap.updatedAt = now().toISOString();
      if (!snap.createdAt) snap.createdAt = snap.updatedAt;
      validateBoard(snap);
      return q.run(async () => {
        const idx = await loadIndex();
        snap.title = dedupeBoardTitle(snap.title, idx.boards, safeId);
        await fs2.mkdirp("boards");
        await fs2.writeFileAtomicText(boardPath(safeId), JSON.stringify(snap));
        upsertIndex(idx, snap);
        await saveIndex(idx);
        return true;
      });
    }
    async function rename(id, title) {
      const safeId = checkDocId(id);
      const nextTitle = normalizeTitle(title);
      return q.run(async () => {
        const idx = await loadIndex();
        if (hasBoardTitleConflict(nextTitle, idx.boards, safeId)) {
          const err = new Error(`\u5DF2\u5B58\u5728\u540C\u540D\u753B\u677F\u300C${nextTitle}\u300D`);
          err.code = "BOARD_TITLE_CONFLICT";
          err.suggestedTitle = dedupeBoardTitle(nextTitle, idx.boards, safeId);
          throw err;
        }
        const p = boardPath(safeId);
        if (!await fs2.exists(p)) throw new Error("\u753B\u677F\u4E0D\u5B58\u5728");
        const raw = await fs2.readFileText(p);
        let board;
        try {
          board = JSON.parse(raw);
          validateBoard(board);
          if (board.id !== safeId) throw new Error("\u753B\u677F ID \u4E0D\u4E00\u81F4");
        } catch (err) {
          if (err && err.futureVersion) throw err;
          await archiveCorrupt(p, safeId, raw);
          idx.boards = idx.boards.filter((b) => b.id !== safeId);
          await saveIndex(idx);
          throw new Error("\u753B\u677F\u6587\u4EF6\u5DF2\u635F\u574F\uFF0C\u5DF2\u7559\u6863\u5907\u4EFD\uFF0C\u65E0\u6CD5\u91CD\u547D\u540D");
        }
        board.title = nextTitle;
        board.updatedAt = now().toISOString();
        await fs2.writeFileAtomicText(p, JSON.stringify(board));
        upsertIndex(idx, board);
        await saveIndex(idx);
        return true;
      });
    }
    async function remove(id) {
      const safeId = checkDocId(id);
      return q.run(async () => {
        const idx = await loadIndex();
        if (!await fs2.rm(thumbPath(safeId))) throw new Error("\u5220\u9664\u753B\u677F\u7F29\u7565\u56FE\u5931\u8D25\uFF08\u6587\u4EF6\u53EF\u80FD\u88AB\u5360\u7528\uFF09");
        if (!await fs2.rm(boardPath(safeId))) throw new Error("\u5220\u9664\u753B\u677F\u6587\u4EF6\u5931\u8D25\uFF08\u6587\u4EF6\u53EF\u80FD\u88AB\u5360\u7528\uFF09");
        let entries = [];
        try {
          entries = await fs2.readdir("boards");
        } catch {
        }
        const re = new RegExp(`^${safeId}\\.corrupt-\\d+\\.json$`);
        for (const e of entries) {
          if (re.test(e.name)) await fs2.rm(`boards/${e.name}`);
        }
        idx.boards = idx.boards.filter((b) => b.id !== safeId);
        await saveIndex(idx);
        return true;
      });
    }
    async function setThumb(id, dataUrl) {
      const safeId = checkDocId(id);
      const m = /^data:image\/(jpeg|png);base64,(.+)$/.exec(String(dataUrl || ""));
      if (!m) throw new Error("\u65E0\u6548\u7684\u7F29\u7565\u56FE\u6570\u636E");
      return q.run(async () => {
        await sweepTmpOnce();
        if (!await fs2.exists(boardPath(safeId))) return false;
        await fs2.mkdirp("boards");
        await fs2.writeFileAtomicB64(thumbPath(safeId), m[2]);
        return true;
      });
    }
    async function hasThumb(id) {
      const safeId = checkDocId(id);
      return q.run(async () => {
        await sweepTmpOnce();
        return fs2.exists(thumbPath(safeId));
      });
    }
    const emptyScratch = () => ({
      version: 1,
      updatedAt: now().toISOString(),
      bg: { ...DEFAULT_BG },
      size: { ...DEFAULT_SIZE },
      strokes: []
    });
    function readScratch() {
      return q.run(async () => {
        await sweepTmpOnce();
        return readSidecarJson({
          fs: fs2,
          path: "boards/scratch.json",
          dir: "boards",
          docId: "scratch",
          label: "\u4E34\u65F6\u8349\u7A3F",
          empty: emptyScratch,
          validate: validateScratch
        });
      });
    }
    async function writeScratch(data) {
      const snap = JSON.parse(JSON.stringify(data));
      snap.version = 1;
      snap.updatedAt = now().toISOString();
      validateScratch(snap);
      return q.run(async () => {
        await sweepTmpOnce();
        await fs2.mkdirp("boards");
        await fs2.writeFileAtomicText("boards/scratch.json", JSON.stringify(snap));
        return true;
      });
    }
    function clearScratch() {
      return q.run(async () => {
        await sweepTmpOnce();
        if (!await fs2.rm("boards/scratch.json")) throw new Error("\u5220\u9664\u4E34\u65F6\u8349\u7A3F\u5931\u8D25\uFF08\u6587\u4EF6\u53EF\u80FD\u88AB\u5360\u7528\uFF09");
        return true;
      });
    }
    return {
      list,
      create,
      read,
      write,
      rename,
      remove,
      setThumb,
      hasThumb,
      readScratch,
      writeScratch,
      clearScratch,
      settled: () => q.settled()
    };
  }

  // bridge/sha256.mjs
  async function sha256Hex(data) {
    const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
    const digest = await crypto.subtle.digest("SHA-256", bytes);
    return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
  }

  // node_modules/@capacitor/app/dist/esm/index.js
  init_dist();
  var App = registerPlugin("App", {
    web: () => Promise.resolve().then(() => (init_web2(), web_exports2)).then((m) => new m.AppWeb())
  });

  // bridge/native.mjs
  init_dist();
  var SolaceNative = registerPlugin("SolaceNative");
  async function findApps(keyword) {
    const r = await SolaceNative.findApps({ keyword: String(keyword || "") });
    if (r && r.error) throw new Error(r.error);
    return r.apps || [];
  }
  var OLIB_KEYWORDS = ["olib", "open_library", "openlibrary", "open library"];
  async function findOlibCandidates() {
    const seen = /* @__PURE__ */ new Map();
    for (const kw of OLIB_KEYWORDS) {
      try {
        for (const app of await findApps(kw)) {
          if (!seen.has(app.package)) seen.set(app.package, app);
        }
      } catch {
      }
    }
    return [...seen.values()].sort((a, b) => (b.package === "com.open_library.app") - (a.package === "com.open_library.app"));
  }
  async function launchApp(pkg) {
    const r = await SolaceNative.launchApp({ package: pkg });
    if (r && r.error) throw new Error(r.error);
    return !!r.ok;
  }
  async function pickFolder() {
    const r = await SolaceNative.pickFolder();
    if (r && !r.canceled && (!r.name || r.name === "\u6240\u9009\u6587\u4EF6\u5939")) {
      try {
        const tail = decodeURIComponent(String(r.uri)).split("/").filter(Boolean).pop() || "";
        const name = tail.replace(/^primary:/, "").split("/").pop();
        if (name) r.name = name;
      } catch {
      }
    }
    return r;
  }
  async function listPdfs(uri) {
    const r = await SolaceNative.listPdfs({ uri });
    if (r && r.error) throw new Error(r.error);
    return r.files || [];
  }
  async function pickPdfs() {
    return SolaceNative.pickPdfs();
  }
  async function copyAndHash(uri, destPath) {
    const r = await SolaceNative.copyAndHash({ uri, destPath });
    if (r && r.error) throw new Error(r.error);
    return r;
  }
  async function hashLibraryPath(path) {
    const r = await SolaceNative.hashLibraryPath({ path });
    if (r && r.error) throw new Error(r.error);
    return r;
  }

  // bridge/olib-watch.mjs
  function createWatch({ lib: lib2, fs: fs2, getSettings, listFiles = listPdfs, copyFileAndHash = copyAndHash }) {
    let callbacks = null;
    let scanSeq = 0;
    let lastScanAt = 0;
    let scanning = false;
    let scanningSettled = Promise.resolve();
    let rescanTimer = null;
    const RESCAN_THROTTLE_MS = 3e4;
    const failed = /* @__PURE__ */ new Map();
    const warnedUnknown = /* @__PURE__ */ new Set();
    let notifyQueue = [];
    let notifyTimer = null;
    let state = null;
    let stateDirty = false;
    function init(cb) {
      callbacks = cb || {};
    }
    async function loadState() {
      if (state) return state;
      await fs2.rm("watch-state.json.tmp");
      try {
        state = JSON.parse(await fs2.readFileText("watch-state.json"));
        if (!state || typeof state !== "object" || Array.isArray(state)) state = {};
      } catch {
        state = {};
      }
      return state;
    }
    async function saveState() {
      if (!stateDirty) return;
      stateDirty = false;
      try {
        await fs2.writeFileAtomicText("watch-state.json", JSON.stringify(state));
      } catch {
      }
    }
    function notifyImported(doc) {
      notifyQueue.push({ id: doc.id, title: doc.title });
      clearTimeout(notifyTimer);
      notifyTimer = setTimeout(() => {
        const docs = notifyQueue;
        notifyQueue = [];
        if (docs.length && callbacks && callbacks.onImported) callbacks.onImported(docs);
      }, 800);
    }
    function reportError(message) {
      if (callbacks && callbacks.onError) callbacks.onError(message);
    }
    async function importOne(file, st, isCurrent) {
      try {
        const doc = await lib2.importVia({ fileName: file.name }, (staging) => {
          if (!isCurrent()) throw Object.assign(new Error("\u626B\u63CF\u5DF2\u53D6\u6D88"), { canceled: true });
          return copyFileAndHash(file.uri, staging);
        });
        const catId = getSettings().watchCategory;
        if (catId && lib2.hasCategory(catId)) {
          try {
            await lib2.updateDoc(doc.id, { categoryId: catId });
          } catch {
          }
        }
        st[file.uri] = { size: file.size, mtime: file.mtime };
        stateDirty = true;
        notifyImported(doc);
      } catch (err) {
        if (err?.canceled) return;
        if (err && err.duplicate) {
          st[file.uri] = { size: file.size, mtime: file.mtime };
          stateDirty = true;
          return;
        }
        failed.set(file.uri, file.mtime);
        reportError(`${file.name} \u5165\u5E93\u5931\u8D25\uFF08${err && err.message || err}\uFF09\uFF0C\u672C\u6B21\u8FD0\u884C\u5185\u4E0D\u518D\u91CD\u8BD5`);
      }
    }
    function shouldRun() {
      if (scanning) return false;
      return Date.now() - lastScanAt >= RESCAN_THROTTLE_MS;
    }
    function scheduleDelayedRescan() {
      if (rescanTimer) return;
      rescanTimer = setTimeout(() => {
        rescanTimer = null;
        scan({});
      }, RESCAN_THROTTLE_MS);
    }
    async function scan(opts = {}) {
      let s2 = getSettings();
      if (!s2.watchTreeUri || s2.watchEnabled === false) {
        scanSeq++;
        return;
      }
      if (scanning && !opts.force) {
        scheduleDelayedRescan();
        return;
      }
      while (scanning) {
        await scanningSettled;
        s2 = getSettings();
        if (!s2.watchTreeUri || s2.watchEnabled === false) {
          scanSeq++;
          return;
        }
      }
      if (!opts.force && !shouldRun()) {
        scheduleDelayedRescan();
        return;
      }
      scanning = true;
      let settleSignal = null;
      scanningSettled = new Promise((r) => {
        settleSignal = r;
      });
      const gen = ++scanSeq;
      const isCurrent = () => {
        const current = getSettings();
        return gen === scanSeq && current.watchEnabled !== false && current.watchTreeUri === s2.watchTreeUri;
      };
      try {
        const st = await loadState();
        const files = await listFiles(s2.watchTreeUri);
        if (!isCurrent()) return;
        const seen = new Set(files.map((f2) => f2.uri));
        for (const k of Object.keys(st)) {
          if (!seen.has(k)) {
            delete st[k];
            stateDirty = true;
          }
        }
        for (const k of [...failed.keys()]) {
          if (!seen.has(k)) failed.delete(k);
        }
        const usable = [];
        const unknown = [];
        for (const f2 of files) {
          if (Number.isFinite(f2.size) && f2.size > 0 && Number.isFinite(f2.mtime) && f2.mtime > 0) usable.push(f2);
          else unknown.push(f2);
        }
        let freshUnknown = false;
        for (const f2 of unknown) {
          if (warnedUnknown.has(f2.uri)) continue;
          warnedUnknown.add(f2.uri);
          freshUnknown = true;
        }
        for (const f2 of usable) warnedUnknown.delete(f2.uri);
        if (freshUnknown) reportError("\u76D1\u89C6\u76EE\u5F55\u6709\u6587\u4EF6\u7F3A\u5C11\u5927\u5C0F/\u4FEE\u6539\u65F6\u95F4\u5143\u6570\u636E\uFF0C\u672A\u81EA\u52A8\u5165\u5E93\uFF08\u53EF\u624B\u52A8\u5BFC\u5165\uFF09");
        const candidates = usable.filter((f2) => {
          const seen2 = st[f2.uri];
          if (!seen2) return true;
          return seen2.size !== f2.size || seen2.mtime !== f2.mtime;
        });
        if (candidates.length) {
          await new Promise((r) => setTimeout(r, 1500));
          if (!isCurrent()) return;
          const again = new Map((await listFiles(s2.watchTreeUri)).map((f2) => [f2.uri, f2]));
          for (const f2 of candidates) {
            if (!isCurrent()) return;
            const cur = again.get(f2.uri);
            if (!cur || cur.size !== f2.size || cur.mtime !== f2.mtime) continue;
            const failedAt = failed.get(f2.uri);
            if (failedAt != null && failedAt === cur.mtime) continue;
            await importOne(f2, st, isCurrent);
          }
        }
        await saveState();
        lastScanAt = Date.now();
      } catch (err) {
        reportError(`\u81EA\u52A8\u5165\u5E93\uFF1A${err && err.message || err}\uFF08\u53EF\u5230\u8BBE\u7F6E \u2192 \u8D44\u6599\u5E93 \u91CD\u65B0\u9009\u62E9\u6587\u4EF6\u5939\uFF09`);
      } finally {
        scanning = false;
        settleSignal?.();
      }
    }
    return { init, scan };
  }

  // bridge/boot.mjs
  var randomUUID = () => {
    if (globalThis.crypto && typeof globalThis.crypto.randomUUID === "function") {
      return globalThis.crypto.randomUUID();
    }
    return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
      const r = Math.random() * 16 | 0;
      return (c === "x" ? r : r & 3 | 8).toString(16);
    });
  };
  var lib = createLibrary({
    fs,
    sha256: sha256Hex,
    randomUUID,
    hashStorageFile: hashLibraryPath,
    // 删书提交后、清文件前，等在途侧车/笔记写队列结算：它们可能已过
    // isAlive 检查，仍在 await 的 rename 会把刚删的文件复活（TOCTOU）
    beforeFileCleanup: async () => {
      await Promise.all([notes.settled(), annotations.settled(), links.settled()]);
    }
  });
  var docAlive = (id) => lib.hasDocument(id);
  var notes = createNotes({ fs, isAlive: docAlive });
  var annotations = createAnnotations({ fs, isAlive: docAlive });
  var links = createLinks({ fs, isAlive: docAlive });
  var boards = createBoards({ fs, randomUUID });
  var watch = createWatch({ lib, fs, getSettings: () => lib.getSettings() });
  var ready = lib.init();
  ready.catch((err) => {
    const div = document.createElement("div");
    div.style.cssText = "position:fixed;inset:0;z-index:9999;background:#101418;color:#e8edf2;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:14px;padding:48px;text-align:center;font-size:15px;line-height:1.8;font-family:sans-serif";
    const msg = document.createElement("div");
    msg.style.cssText = "opacity:.75;max-width:560px;word-break:break-all;font-size:13px";
    msg.textContent = String(err && err.message || err);
    div.innerHTML = '<div style="font-size:42px">\u26A0\uFE0F</div><b style="font-size:17px">\u8D44\u6599\u5E93\u65E0\u6CD5\u521D\u59CB\u5316</b>';
    div.appendChild(msg);
    const hint = document.createElement("div");
    hint.style.cssText = "opacity:.5;font-size:12.5px";
    hint.textContent = "\u6E05\u7406\u5B58\u50A8\u7A7A\u95F4\u6216\u91CD\u542F\u5E94\u7528\u540E\u91CD\u8BD5\uFF1B\u5DF2\u5165\u5E93\u7684\u4E66\u7C4D\u4E0D\u53D7\u5F71\u54CD";
    div.appendChild(hint);
    document.body.appendChild(div);
  });
  var gate = (fn) => async (...args) => {
    await ready;
    return fn(...args);
  };
  function pickPdfFiles() {
    return new Promise((resolve2) => {
      const input = document.createElement("input");
      input.type = "file";
      input.multiple = true;
      input.accept = "application/pdf,.pdf";
      input.style.display = "none";
      document.body.appendChild(input);
      let settled = false;
      const done = (files) => {
        if (settled) return;
        settled = true;
        input.remove();
        resolve2(files);
      };
      input.addEventListener("change", () => done([...input.files]));
      const onFocus = () => {
        setTimeout(() => {
          if (!settled && (!input.files || !input.files.length)) done([]);
        }, 1200);
      };
      window.addEventListener("focus", onFocus, { once: true });
      input.click();
    });
  }
  async function importDialog() {
    const imported = [];
    const errors = [];
    const duplicates = [];
    let entries = null;
    try {
      const r = await pickPdfs();
      if (r.canceled) return { imported: [], errors: [], duplicates: [] };
      entries = r.files || [];
    } catch {
    }
    const files = entries || await pickPdfFiles();
    for (const f2 of files) {
      try {
        let doc;
        if (entries) {
          doc = await lib.importVia({ fileName: f2.name }, (staging) => copyAndHash(f2.uri, staging));
        } else {
          const bytes = new Uint8Array(await f2.arrayBuffer());
          doc = await lib.importFile({ fileName: f2.name, size: f2.size, bytes });
        }
        imported.push(doc);
      } catch (err) {
        if (err.duplicate) duplicates.push({ file: f2.name, title: err.duplicate.title });
        else errors.push({ file: f2.name, message: String(err.message || err) });
      }
    }
    return { imported, errors, duplicates };
  }
  var solace = {
    // 平台标记：渲染层的移动端分支（打开=预览、拖拽导入禁用等）据此分流
    isMobile: true,
    // 资料库
    getLibrary: gate(() => lib.getData()),
    getOpenStats: gate(() => lib.getOpenStats()),
    importDialog: gate(importDialog),
    importPaths: gate(async () => ({ imported: [], errors: [], duplicates: [] })),
    // 触屏无拖拽导入
    getLibraryInfo: gate(async () => ({ rootDir: await rootUri() || "SolaceLibrary\uFF08\u5E94\u7528\u4E13\u5C5E\u76EE\u5F55\uFF09", canRelocate: false })),
    openLibraryRoot: gate(async () => true),
    // 平板端无文件管理器直达，占位成功
    inspectTarget: gate(async () => {
      throw new Error("\u5E73\u677F\u7AEF\u8D44\u6599\u5E93\u4F4D\u7F6E\u56FA\u5B9A\uFF0C\u4E0D\u652F\u6301\u8FC1\u79FB");
    }),
    relocateLibrary: gate(async () => {
      throw new Error("\u5E73\u677F\u7AEF\u8D44\u6599\u5E93\u4F4D\u7F6E\u56FA\u5B9A\uFF0C\u4E0D\u652F\u6301\u8FC1\u79FB");
    }),
    // 目录选择走 SAF（系统授权）：返回 { canceled, uri, name }，供监视文件夹配置
    pickDirectory: gate(async () => {
      try {
        const r = await pickFolder();
        if (r && !r.canceled && r.persisted === false) {
          window.toast?.("\u8BE5\u6587\u4EF6\u5939\u6388\u6743\u65E0\u6CD5\u6301\u4E45\u5316\uFF0C\u91CD\u542F\u5E94\u7528\u540E\u9700\u91CD\u65B0\u9009\u62E9", 5e3);
        }
        return r && r.canceled ? null : r;
      } catch (err) {
        window.toast?.(`\u9009\u62E9\u6587\u4EF6\u5939\u5931\u8D25\uFF1A${err && err.message || err}`);
        return null;
      }
    }),
    pickFile: gate(async () => null),
    // 文档
    updateDoc: gate((id, patch) => lib.updateDoc(id, patch)),
    // 批量改/删：一次落库（批量归档 50 本不再写 50 次 library.json）
    updateDocs: gate((ids, patch) => lib.updateDocs(ids, patch)),
    removeDoc: gate((id, opts) => lib.removeDoc(id, opts || {})),
    removeDocs: gate((ids, opts) => lib.removeDocs(ids, opts || {})),
    openDoc: gate(async () => {
      throw new Error("\u5E73\u677F\u7AEF\u8BF7\u7528\u5185\u7F6E\u9884\u89C8\u9605\u8BFB");
    }),
    markRead: gate((id) => lib.markOpened(id, "read")),
    readPreview: gate((id) => lib.readFileBuffer(id)),
    // 字节路径（调试/兜底）
    // 库内 PDF 的直读 URL：WebView 原生拦截 _capacitor_file_ 流式返回，
    // 内容不过 JS 桥——预览/封面/索引的加载全走这条（性能关键路径）
    getDocUrl: gate(async (id) => {
      if (!lib.hasDocument(id)) throw new Error(`\u6587\u6863\u4E0D\u5B58\u5728: ${id}`);
      return fileUrl(`files/${id}.pdf`);
    }),
    setProgress: gate((id, page, totalPages) => lib.setProgress(id, page, totalPages)),
    // 全文索引
    getTextIndexStatus: gate(() => lib.getTextIndexStatus()),
    // 渲染层实调三参 (kw, sessionId, seq)（textindex.js searchTextIndex）——检查点
    // 中止认的是每次搜索递增的 seq；sessionId 是库会话号（本端数据层不产出，
    // 恒 undefined），不能当 token 用（否则两参恒等、旧搜索永不退出，且一旦
    // 日后补出非数字会话号，Number()||0 与 !== 比对会让全部搜索立即返回空）
    searchTextIndex: gate((kw, _sessionId, seq) => lib.searchTextIndex(kw, seq)),
    setTextIndex: gate((id, payload) => lib.setTextIndex(id, payload)),
    // 封面
    setCover: gate((id, dataUrl) => lib.setCover(id, dataUrl)),
    getCover: gate((id) => lib.getCoverDataUrl(id)),
    // 封面直读 URL（与 getDocUrl 同一条 _capacitor_file_ 快路径）：渲染层
    // <img src> 由 WebView 原生流式加载，不再把 JPEG base64 过 JS 桥。
    // 文件缺失返回 null，渲染层回落到「重新生成封面」。
    getCoverUrl: gate(async (id) => {
      if (!lib.hasDocument(id)) throw new Error(`\u6587\u6863\u4E0D\u5B58\u5728: ${id}`);
      if (!await fs.exists(`covers/${id}.jpg`)) return null;
      return fileUrl(`covers/${id}.jpg`);
    }),
    // 分类
    addCategory: gate((name, parentId) => lib.addCategory(name, parentId)),
    renameCategory: gate((id, name) => lib.renameCategory(id, name)),
    moveCategory: gate((id, parentId) => lib.moveCategory(id, parentId)),
    removeCategory: gate((id) => lib.removeCategory(id)),
    // 标签
    addTag: gate((name) => lib.addTag(name)),
    removeTag: gate((id) => lib.removeTag(id)),
    // 智能收藏夹
    saveShelf: gate((name, filters) => lib.addSmartShelf(name, filters)),
    renameShelf: gate((id, name) => lib.renameSmartShelf(id, name)),
    removeShelf: gate((id) => lib.removeSmartShelf(id)),
    // 设置
    updateSettings: gate(async (patch) => {
      const s2 = await lib.updateSettings(patch);
      if (patch && typeof patch === "object" && ("watchEnabled" in patch || "watchTreeUri" in patch)) {
        watch.scan({ force: true }).catch(() => {
        });
      }
      return s2;
    }),
    // 外部工具与自动入库（对应桌面端「打开下载器 + 监视文件夹」）
    // 平板端：拉起 Olib（包名可配置，缺省按关键字自动检测）
    launchTool: gate(async () => {
      const s2 = lib.getSettings();
      let pkg = s2.externalToolPackage || "";
      if (!pkg) {
        const apps = await findOlibCandidates();
        if (apps.length === 1) pkg = apps[0].package;
        else if (apps.length > 1) throw new Error("\u68C0\u6D4B\u5230\u591A\u4E2A\u53EF\u80FD\u7684\u5E94\u7528\uFF0C\u8BF7\u5230 \u8BBE\u7F6E \u2192 \u8D44\u6599\u5E93 \u2192 \u4E0B\u8F7D\u5DE5\u5177 \u6307\u5B9A\u5305\u540D");
        else throw new Error("\u672A\u68C0\u6D4B\u5230 Olib\uFF0C\u8BF7\u5148\u5B89\u88C5\uFF1B\u6216\u5230 \u8BBE\u7F6E \u2192 \u8D44\u6599\u5E93 \u2192 \u4E0B\u8F7D\u5DE5\u5177 \u586B\u5199\u5305\u540D");
      }
      const ok = await launchApp(pkg);
      if (!ok) throw new Error(`\u65E0\u6CD5\u542F\u52A8 ${pkg}\uFF08\u5E94\u7528\u53EF\u80FD\u672A\u5B89\u88C5\uFF09`);
      return true;
    }),
    // 原生应用检索（设置面板「检测…」按钮用；Olib 检测走多关键字集合）
    findApps: gate((keyword) => keyword ? findApps(keyword) : findOlibCandidates()),
    // 自动入库事件（app.js 已监听：imported → toast+刷新；error → toast）
    onWatchEvent: (cb) => {
      watch.init({
        onImported: (docs) => cb({ type: "imported", docs }),
        onError: (message) => cb({ type: "error", message })
      });
    },
    // 笔记：列表/新建/删除与桌面端同形；打开改为交内置编辑器（inApp）
    listNotes: gate((id) => notes.list(id)),
    // 建笔记同样受迟到写防御（见顶部 wiring 注释）：拒绝时数据层任务返回
    // null，桥侧转译成显式错误——渲染层当保存失败处理，不会拿空 {file} 走两段写
    createNote: gate(async (id, payload) => {
      const r = await notes.create(id, payload);
      if (!r) throw new Error("\u6587\u6863\u5DF2\u4E0D\u5728\u5E93\u4E2D\uFF0C\u7B14\u8BB0\u672A\u521B\u5EFA");
      return r;
    }),
    openNote: gate(async (id, file) => {
      const doc = lib.getDocument(id);
      const content = await notes.read(id, file);
      return { inApp: true, title: doc && doc.title || "\u7B14\u8BB0", content };
    }),
    // 删除笔记：随后清掉摘录链接的侧车条目。侧车清理失败不把已成功的删除
    // 报成失败——残留条目由下次 readNoteLinks 的孤儿剪除兜底，渲染侧已即时
    // 清缓存重绘（该书没有 links 文件时 rm 返回 true = 无可清理视为成功）
    trashNote: gate(async (id, file) => {
      await notes.trash(id, file);
      try {
        await links.removeEntry(id, file);
      } catch {
      }
    }),
    revealNote: gate(async () => true),
    // 无「在文件夹中查看」，按钮已隐藏
    // 移动端内置编辑器专用：读写笔记正文
    readNote: gate((id, file) => notes.read(id, file)),
    // 数据层以 false 表达「书已不在库」；桥必须转成异常，渲染层才会走失败
    // 提示而不是把编辑当已保存
    writeNote: gate(async (id, file, text) => {
      const r = await notes.write(id, file, text);
      if (r === false) throw new Error("\u6587\u6863\u5DF2\u4E0D\u5728\u5E93\u4E2D\uFF0C\u7B14\u8BB0\u672A\u4FDD\u5B58");
      return r;
    }),
    // 摘录链接锚点（移动端专有；links/<docId>.json，与 notes/ 的 .md 解耦）。
    // 一次读改写：按现存 .md 剪除孤儿（仅发现孤儿时写回），保留损坏告示——读取
    // 失败（目录扫描真故障）会向上抛，不会谎报空表导致误剪
    readNoteLinks: gate(async (id) => {
      return links.readPruned(id, async () => (await notes.list(id)).notes.map((f2) => f2.file));
    }),
    // 迟到写防御（全量审查 P2-4；第四轮审查查活下沉进 links 队列任务内）：
    // 删书后 UI 层的防抖冲刷/重试队列可能仍持有旧书数据（ink.js retryWrites、
    // links setEntry 排队同理），任务执行时查书仍在库，不在则返回 false 拒绝
    setNoteLinkEntry: gate(async (id, file, entry) => {
      const r = await links.setEntry(id, file, entry);
      if (r === false) throw new Error("\u6587\u6863\u5DF2\u4E0D\u5728\u5E93\u4E2D\uFF0C\u6458\u5F55\u951A\u70B9\u672A\u4FDD\u5B58");
      return r;
    }),
    // 手写标注（移动端专有；annotations/<docId>.json，与 notes/ 的 .md 解耦）
    readAnnotations: gate((id) => annotations.read(id)),
    writeAnnotations: gate(async (id, data) => {
      const r = await annotations.write(id, data);
      if (r === false) throw new Error("\u6587\u6863\u5DF2\u4E0D\u5728\u5E93\u4E2D\uFF0C\u6807\u6CE8\u672A\u4FDD\u5B58");
      return r;
    }),
    // 空白画板与下拉草稿（移动端专有；boards/，桌面端静默忽略）
    listBoards: gate(() => boards.list()),
    createBoard: gate((payload) => boards.create(payload)),
    readBoard: gate((id) => boards.read(id)),
    writeBoard: gate((id, board) => boards.write(id, board)),
    renameBoard: gate((id, title) => boards.rename(id, title)),
    deleteBoard: gate((id) => boards.remove(id)),
    setBoardThumb: gate((id, dataUrl) => boards.setThumb(id, dataUrl)),
    getBoardThumbUrl: gate(async (id) => {
      const safe = checkDocId(id);
      if (!await boards.hasThumb(safe)) return null;
      return fileUrl(`boards/${safe}.thumb.jpg`);
    }),
    readScratch: gate(() => boards.readScratch()),
    writeScratch: gate((data) => boards.writeScratch(data)),
    clearScratch: gate(() => boards.clearScratch()),
    // 桌面端经 webUtils 转换 File 路径；平板端不提供，渲染层据此禁用拖入导入
    getStartupNotice: () => lib.getStartupNotice()
  };
  window.solace = solace;
  ready.then(() => {
    setTimeout(() => watch.scan({ force: true }).catch(() => {
    }), 3e3);
  }).catch(() => {
  });
  App.addListener("appStateChange", ({ isActive }) => {
    if (isActive) {
      ready.then(() => watch.scan()).catch(() => {
      });
      return;
    }
    window.dispatchEvent(new CustomEvent("solace-ink-flush"));
    window.dispatchEvent(new CustomEvent("solace-board-flush"));
  });
  var dialogStack = [];
  {
    const origShowModal = HTMLDialogElement.prototype.showModal;
    HTMLDialogElement.prototype.showModal = function(...args) {
      origShowModal.apply(this, args);
      const idx = dialogStack.indexOf(this);
      if (idx >= 0) dialogStack.splice(idx, 1);
      dialogStack.push(this);
    };
    document.addEventListener("close", (e) => {
      const i = dialogStack.indexOf(e.target);
      if (i >= 0) dialogStack.splice(i, 1);
    }, true);
  }
  function topOpenDialog() {
    while (dialogStack.length) {
      const d = dialogStack[dialogStack.length - 1];
      if (d && d.open && d.isConnected !== false) return d;
      dialogStack.pop();
    }
    return null;
  }
  var lastBackAt = 0;
  App.addListener("backButton", () => {
    const dlg = topOpenDialog();
    if (dlg) {
      const ev = new CustomEvent("solace-close-request", { cancelable: true });
      dlg.dispatchEvent(ev);
      if (!ev.defaultPrevented) dlg.close();
      lastBackAt = 0;
      return;
    }
    const overlay = document.getElementById("previewOverlay");
    if (overlay && !overlay.hidden) {
      if (window.__radialClose?.()) {
        lastBackAt = 0;
        return;
      }
      if (window.__scratchClose?.()) {
        lastBackAt = 0;
        return;
      }
      if (window.__dialClose?.()) {
        lastBackAt = 0;
        return;
      }
      if (window.__toolsClose?.()) {
        lastBackAt = 0;
        return;
      }
      if (window.linkSelecting) {
        window.dispatchEvent(new CustomEvent("solace-link-cancel-request"));
        lastBackAt = 0;
        return;
      }
      if (window.inkActive) {
        window.dispatchEvent(new CustomEvent("solace-ink-exit-request"));
        lastBackAt = 0;
        return;
      }
      const tocPanel = document.getElementById("tocPanel");
      if (tocPanel && !tocPanel.hidden) {
        tocPanel.hidden = true;
        lastBackAt = 0;
        return;
      }
      const notesPanel = document.getElementById("notesPanel");
      if (notesPanel && !notesPanel.hidden) {
        document.getElementById("btnNotes")?.click();
        lastBackAt = 0;
        return;
      }
      document.getElementById("btnPreviewClose")?.click();
      lastBackAt = 0;
      return;
    }
    const topbarMore = document.getElementById("topbarMore");
    if (topbarMore && topbarMore.classList.contains("open")) {
      topbarMore.classList.remove("open");
      const moreTrigger = document.getElementById("btnTopbarMore");
      if (moreTrigger) {
        moreTrigger.classList.remove("on");
        moreTrigger.setAttribute("aria-expanded", "false");
      }
      lastBackAt = 0;
      return;
    }
    const sidebar = document.querySelector(".sidebar");
    if (sidebar && sidebar.classList.contains("open")) {
      sidebar.classList.remove("open");
      const bd = document.getElementById("drawerBackdrop");
      if (bd) bd.hidden = true;
      lastBackAt = 0;
      return;
    }
    if (window.__spine3dBack?.()) {
      lastBackAt = 0;
      return;
    }
    const now = Date.now();
    if (now - lastBackAt < 2e3) {
      App.exitApp();
    } else {
      lastBackAt = now;
      window.toast?.("\u518D\u6309\u4E00\u6B21\u9000\u51FA Solace", 1600);
    }
  });
  ready.then(async () => {
    const notice = lib.getStartupNotice();
    if (!notice) return;
    let tries = 0;
    const timer = setInterval(() => {
      tries++;
      if (typeof window.toast === "function") {
        window.toast(notice, 8e3);
        clearInterval(timer);
      } else if (tries > 40) {
        clearInterval(timer);
      }
    }, 250);
  }).catch(() => {
  });
})();
