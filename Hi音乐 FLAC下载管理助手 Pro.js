// ==UserScript==
// @name         Hi音乐 FLAC下载管理助手 Pro
// @namespace    http://tampermonkey.net/
// @version      3.6
// @description  对接远程下载器并支持复制歌词
// @author       sxz799
// @match        https://flac.music.hi.cn/*
// @grant        GM_xmlhttpRequest
// @grant        GM_setValue
// @grant        GM_getValue
// @grant        unsafeWindow
// @connect      *
// ==/UserScript==
(function () {
    "use strict";
    const SERVER_CONFIG_KEY = "music_downloader_server";
    const OBJ_EXPIRE = 22594426;

    function ensureLocalStorageState() {
        const now = Date.now();
        const objRaw = localStorage.getItem("obj");
        let obj;

        try {
            obj = objRaw ? JSON.parse(objRaw) : null;
        } catch (error) {
            obj = null;
        }

        if (
            !obj ||
            obj.data !== 1 ||
            !Number.isFinite(obj.time) ||
            !Number.isFinite(obj.expire) ||
            now >= obj.time + obj.expire
        ) {
            localStorage.setItem("obj", JSON.stringify({
                data: 1,
                time: now,
                expire: OBJ_EXPIRE
            }));
        }

        if (localStorage.getItem("yz") !== "1") {
            localStorage.setItem("yz", "1");
        }
    }

    function getToastContainer() {
        let container = document.querySelector("#flac-toast-container");
        if (container) return container;

        container = document.createElement("div");
        container.id = "flac-toast-container";
        container.style.cssText = `
            position:fixed;
            right:16px;
            bottom:16px;
            display:flex;
            flex-direction:column;
            gap:10px;
            z-index:100000000;
            pointer-events:none;
            max-width:420px;
        `;
        document.body.appendChild(container);
        return container;
    }

    function showToast(message, type = "info", duration = 2600) {
        const typeStyleMap = {
            success: {
                background: "linear-gradient(135deg, #52c41a 0%, #389e0d 100%)",
                shadow: "rgba(56, 158, 13, 0.28)"
            },
            error: {
                background: "linear-gradient(135deg, #ff4d4f 0%, #d9363e 100%)",
                shadow: "rgba(217, 54, 62, 0.28)"
            },
            warning: {
                background: "linear-gradient(135deg, #faad14 0%, #d48806 100%)",
                shadow: "rgba(212, 136, 6, 0.28)"
            },
            info: {
                background: "linear-gradient(135deg, #1677ff 0%, #0958d9 100%)",
                shadow: "rgba(9, 88, 217, 0.28)"
            }
        };
        const style = typeStyleMap[type] || typeStyleMap.info;
        const toast = document.createElement("div");
        toast.textContent = message;
        toast.style.cssText = `
            color:#fff;
            padding:12px 14px;
            border-radius:10px;
            background:${style.background};
            box-shadow:0 8px 24px ${style.shadow};
            font-size:13px;
            line-height:1.5;
            white-space:pre-wrap;
            word-break:break-word;
            opacity:0;
            transform:translateY(8px);
            transition:opacity .2s ease, transform .2s ease;
        `;

        const container = getToastContainer();
        container.appendChild(toast);

        requestAnimationFrame(() => {
            toast.style.opacity = "1";
            toast.style.transform = "translateY(0)";
        });

        setTimeout(() => {
            toast.style.opacity = "0";
            toast.style.transform = "translateY(8px)";
            setTimeout(() => toast.remove(), 220);
        }, duration);
    }

    async function copyTextToClipboard(text, pageWindow) {
        if (pageWindow.navigator.clipboard && pageWindow.isSecureContext) {
            await pageWindow.navigator.clipboard.writeText(text);
            return;
        }

        const textarea = document.createElement("textarea");
        textarea.value = text;
        textarea.setAttribute("readonly", "");
        textarea.style.cssText = "position:fixed;left:-9999px;top:0";
        document.body.appendChild(textarea);
        textarea.focus();
        textarea.select();

        try {
            if (!document.execCommand("copy")) {
                throw new Error("浏览器未能复制歌词");
            }
        } finally {
            textarea.remove();
        }
    }

    function installLyricCopyOverride() {
        const pageWindow = typeof unsafeWindow !== "undefined" ? unsafeWindow : window;
        const originalFetch = pageWindow.fetch;
        if (typeof originalFetch !== "function") return;

        let suppressLrcDownload = false;
        let suppressTimer = null;

        pageWindow.addEventListener("flac-lyrics-copy-success", () => {
            showToast("歌词已复制到剪贴板", "success");
        });
        pageWindow.addEventListener("flac-lyrics-copy-error", event => {
            const reason = typeof event.detail === "string" ? `：${event.detail}` : "";
            showToast(`复制歌词失败${reason}，已继续下载歌词文件`, "error", 3600);
        });
        const anchorPrototype = pageWindow.HTMLAnchorElement.prototype;
        const originalAnchorClick = anchorPrototype.click;
        anchorPrototype.click = function () {
            if (suppressLrcDownload && /\.lrc$/i.test(this.download || "")) {
                suppressLrcDownload = false;
                pageWindow.clearTimeout(suppressTimer);
                return;
            }
            return originalAnchorClick.call(this);
        };

        pageWindow.fetch = async function (input, init) {
            const requestUrl = typeof input === "string" ? input : input && input.url;
            let isLyricRequest = false;
            try {
                isLyricRequest = new pageWindow.URL(requestUrl, pageWindow.location.href)
                    .searchParams.get("act") === "getLyric";
            } catch {
                // Leave non-URL fetch inputs to the page's original fetch implementation.
            }

            const response = await originalFetch.call(pageWindow, input, init);
            if (!isLyricRequest || !response.ok) return response;

            let payload;
            try {
                payload = await response.clone().json();
            } catch {
                return response;
            }
            if (payload.code !== 0) return response;

            try {
                if (typeof payload.data !== "string" || payload.data.length === 0) {
                    throw new Error("歌词内容为空或格式不正确");
                }
                await copyTextToClipboard(payload.data, pageWindow);
                suppressLrcDownload = true;
                pageWindow.clearTimeout(suppressTimer);
                suppressTimer = pageWindow.setTimeout(() => {
                    suppressLrcDownload = false;
                }, 3000);
                pageWindow.dispatchEvent(new pageWindow.Event("flac-lyrics-copy-success"));
            } catch (error) {
                const message = error && error.message ? error.message : "剪贴板不可用";
                pageWindow.dispatchEvent(new pageWindow.CustomEvent("flac-lyrics-copy-error", {
                    detail: message
                }));
            }

            return response;
        };
    }

    function closeDialog(dialog, result, resolve) {
        if (!dialog) return;
        dialog.style.opacity = "0";
        const card = dialog.querySelector(".flac-dialog-card");
        if (card) {
            card.style.transform = "translateY(8px)";
        }
        setTimeout(() => {
            dialog.remove();
            resolve(result);
        }, 180);
    }

    function openDialog({ title, message, mode = "confirm", defaultValue = "", confirmText = "确定", cancelText = "取消" }) {
        const existing = document.querySelector("#flac-dialog-overlay");
        if (existing) existing.remove();

        return new Promise(resolve => {
            let finished = false;
            const overlay = document.createElement("div");
            overlay.id = "flac-dialog-overlay";
            overlay.style.cssText = `
                position:fixed;
                inset:0;
                display:flex;
                align-items:center;
                justify-content:center;
                background:rgba(0,0,0,.35);
                z-index:100000001;
                opacity:0;
                transition:opacity .18s ease;
            `;

            const card = document.createElement("div");
            card.className = "flac-dialog-card";
            card.style.cssText = `
                width:min(420px, calc(100vw - 32px));
                background:#fff;
                border-radius:14px;
                box-shadow:0 16px 40px rgba(0,0,0,.22);
                padding:18px;
                color:#222;
                transform:translateY(8px);
                transition:transform .18s ease;
            `;

            const titleEl = document.createElement("div");
            titleEl.textContent = title;
            titleEl.style.cssText = "font-size:16px;font-weight:700;margin-bottom:10px;";
            card.appendChild(titleEl);

            const messageEl = document.createElement("div");
            messageEl.textContent = message;
            messageEl.style.cssText = "font-size:13px;line-height:1.6;color:#555;white-space:pre-wrap;word-break:break-word;";
            card.appendChild(messageEl);

            let input = null;
            if (mode === "prompt") {
                input = document.createElement("input");
                input.type = "text";
                input.value = defaultValue;
                input.style.cssText = `
                    width:100%;
                    margin-top:14px;
                    padding:10px 12px;
                    border:1px solid #d9d9d9;
                    border-radius:8px;
                    outline:none;
                    font-size:13px;
                    box-sizing:border-box;
                `;
                card.appendChild(input);
            }

            const actions = document.createElement("div");
            actions.style.cssText = "display:flex;justify-content:flex-end;gap:10px;margin-top:18px;";

            const cancelBtn = document.createElement("button");
            cancelBtn.type = "button";
            cancelBtn.textContent = cancelText;
            cancelBtn.style.cssText = `
                height:34px;
                padding:0 14px;
                border-radius:8px;
                border:1px solid #d9d9d9;
                background:#fff;
                color:#555;
                cursor:pointer;
            `;

            const confirmBtn = document.createElement("button");
            confirmBtn.type = "button";
            confirmBtn.textContent = confirmText;
            confirmBtn.style.cssText = `
                height:34px;
                padding:0 14px;
                border-radius:8px;
                border:none;
                background:#1677ff;
                color:#fff;
                cursor:pointer;
            `;

            function finalize(result) {
                if (finished) return;
                finished = true;
                document.removeEventListener("keydown", onKeydown);
                closeDialog(overlay, result, resolve);
            }

            function onKeydown(event) {
                if (!document.body.contains(overlay)) {
                    document.removeEventListener("keydown", onKeydown);
                    return;
                }
                if (event.key === "Escape") {
                    event.preventDefault();
                    finalize(mode === "prompt" ? null : false);
                    return;
                }
                if (event.key === "Enter" && mode === "prompt" && document.activeElement === input) {
                    event.preventDefault();
                    finalize(input.value);
                }
            }

            cancelBtn.onclick = () => finalize(mode === "prompt" ? null : false);
            confirmBtn.onclick = () => finalize(mode === "prompt" ? input.value : true);

            actions.appendChild(cancelBtn);
            actions.appendChild(confirmBtn);
            card.appendChild(actions);
            overlay.appendChild(card);
            document.body.appendChild(overlay);

            overlay.addEventListener("click", event => {
                if (event.target === overlay) {
                    finalize(mode === "prompt" ? null : false);
                }
            });

            document.addEventListener("keydown", onKeydown);

            requestAnimationFrame(() => {
                overlay.style.opacity = "1";
                card.style.transform = "translateY(0)";
                if (input) {
                    input.focus();
                    input.select();
                } else {
                    confirmBtn.focus();
                }
            });
        });
    }

    function showConfirm(message, title = "请确认") {
        return openDialog({ title, message, mode: "confirm" });
    }

    function showPrompt(message, defaultValue = "", title = "请输入") {
        return openDialog({ title, message, mode: "prompt", defaultValue, confirmText: "保存" });
    }
    
    // 获取服务器地址
    function getServerUrl() {
        return GM_getValue(SERVER_CONFIG_KEY, "http://localhost:8080");
    }
    
    // 设置服务器地址
    function setServerUrl(url) {
        GM_setValue(SERVER_CONFIG_KEY, url);
    }
    
    // 配置服务器地址
    async function configServer() {
        const currentUrl = getServerUrl();
        const newUrl = await showPrompt("请输入音乐下载器服务器地址：", currentUrl, "配置远程下载器");
        if (newUrl !== null && newUrl.trim() !== "") {
            setServerUrl(newUrl.trim());
            showToast("服务器地址已保存：" + newUrl.trim(), "success");
        }
    }
    
    // 推送单个音乐到下载器
    function pushToDownloader(item, showAlert = true) {
        const serverUrl = getServerUrl();
        return new Promise((resolve, reject) => {
            GM_xmlhttpRequest({
                method: "POST",
                url: `${serverUrl}/api/push`,
                headers: {
                    "Content-Type": "application/json"
                },
                data: JSON.stringify({
                    name: item.name,
                    url: item.url,
                    time: item.time
                }),
                onload(res) {
                    if (res.status >= 200 && res.status < 300) {
                        if (showAlert) showToast(`已推送到下载器：${item.name}`, "success");
                        resolve({ success: true });
                    } else {
                        if (showAlert) showToast(`推送失败：${res.statusText}`, "error", 3600);
                        reject(new Error(res.statusText));
                    }
                },
                onerror(err) {
                    if (showAlert) showToast(`推送失败：${err.message}`, "error", 3600);
                    reject(err);
                }
            });
        });
    }
    
    // 添加远程下载器操作按钮
    function addDownloaderButtons() {
        const actions = document.querySelector(".download-actions");
        if (!actions) return;
        if (actions.querySelector(".flac-push-btn")) return;

        const configBtn = document.createElement("button");
        configBtn.type = "button";
        configBtn.className = "flac-config-btn";
        configBtn.innerHTML = "⚙️ 配置地址";
        configBtn.style.cssText = `
            margin-left: 10px;
            padding: 8px 16px;
            border: 1px solid #1677ff;
            border-radius: 6px;
            background: #fff;
            color: #1677ff;
            font-size: 14px;
            cursor: pointer;
        `;
        configBtn.onclick = configServer;
        actions.appendChild(configBtn);

        const pushBtn = document.createElement("button");
        pushBtn.type = "button";
        pushBtn.className = "flac-push-btn";
        pushBtn.innerHTML = "🚀 远程推送";
        pushBtn.style.cssText = `
            margin-left: 10px;
            padding: 8px 16px;
            border: none;
            border-radius: 6px;
            background: linear-gradient(135deg, #722ed1 0%, #531dab 100%);
            color: white;
            font-size: 14px;
            font-weight: 500;
            cursor: pointer;
            transition: all 0.3s ease;
            box-shadow: 0 2px 8px rgba(114, 46, 209, 0.3);
        `;

        // 悬停效果
        pushBtn.onmouseenter = function () {
            this.style.transform = "translateY(-2px)";
            this.style.boxShadow = "0 4px 12px rgba(114, 46, 209, 0.4)";
        };
        pushBtn.onmouseleave = function () {
            this.style.transform = "translateY(0)";
            this.style.boxShadow = "0 2px 8px rgba(114, 46, 209, 0.3)";
        };

        pushBtn.onclick = function () {
            const nameDom = document.querySelector(".download-detail .truncate");
            const name = nameDom ? nameDom.innerText.replace(/^名称[:：]\s*/, "").trim() : "未知歌曲";
            const link = actions.querySelector("a[href]");
            if (!link) {
                showToast("没有找到下载地址", "error", 3600);
                return;
            }
            
            pushToDownloader({
                name: name,
                url: link.href,
                time: new Date().toLocaleString()
            }).then(() => {
                pushBtn.innerHTML = "✓ 已远程推送";
                pushBtn.style.background = "linear-gradient(135deg, #52c41a 0%, #389e0d 100%)";
                setTimeout(() => {
                    pushBtn.innerHTML = "🚀 远程推送";
                    pushBtn.style.background = "linear-gradient(135deg, #722ed1 0%, #531dab 100%)";
                }, 1500);
            }).catch(() => {
                pushBtn.innerHTML = "✗ 远程推送失败";
                pushBtn.style.background = "linear-gradient(135deg, #ff4d4f 0%, #d9363e 100%)";
                setTimeout(() => {
                    pushBtn.innerHTML = "🚀 远程推送";
                    pushBtn.style.background = "linear-gradient(135deg, #722ed1 0%, #531dab 100%)";
                }, 1500);
            });
        };
        actions.appendChild(pushBtn);


    }

    // 页面监听
    const observer = new MutationObserver(() => {
        addDownloaderButtons();
    });
    observer.observe(document.body, { childList: true, subtree: true });

    // 初始化
    ensureLocalStorageState();
    installLyricCopyOverride();
    setTimeout(() => {
        addDownloaderButtons();
    }, 1000);
})();
