// ==UserScript==
// @name         RootiCare Viewer 快捷鍵
// @namespace    https://editoreu.rooticare.com/
// @version      1.0.0
// @description  在 ECG Viewer（/viewer/）以 Q / E 前後移動心電圖時間（同 ← / →），A / D 以一半的距離移動。
// @author       Alex
// @homepageURL  https://github.com/NineKey1028/userscripts/tree/main/scripts/rooticare
// @supportURL   https://github.com/NineKey1028/userscripts/issues
// @updateURL    https://raw.githubusercontent.com/NineKey1028/userscripts/main/scripts/rooticare/RootiCare%20Viewer%20快捷鍵.user.js
// @downloadURL  https://raw.githubusercontent.com/NineKey1028/userscripts/main/scripts/rooticare/RootiCare%20Viewer%20快捷鍵.user.js
// @match        https://editor.rooticare.com/viewer/*
// @match        https://editoreu.rooticare.com/viewer/*
// @match        https://report2.rooticare.com/viewer/*
// @match        https://report3.rooticare.com/viewer/*
// @run-at       document-idle
// @grant        none
// @inject-into  page
// ==/UserScript==

/*
 * ── 使用教學 ────────────────────────────────────────────
 * ECG Viewer（Back to Holter Report 那一頁）：
 *   Q / E   往前／往後移動心電圖時間，與網站的 ← / → 相同（一次一行 30 秒，趨勢圖上的時間線跟著移動）；
 *           按住會連續移動，按住超過 3 秒改為快速移動，放開後載入心電圖（與網站原本按住方向鍵相同）
 *   A / D   以 Q / E 一半的距離（15 秒）往前／往後移動；按住會連續移動；不會超出紀錄的開頭與結尾
 * 游標在輸入框（時間輸入框、Player Speed 等）中，或按著 Ctrl／Alt／Command 時不作用。
 */

(() => {
    'use strict';

    const ARROWS = { KeyQ: 'ArrowLeft', KeyE: 'ArrowRight' };
    const HALF_STEPS = { KeyA: -1, KeyD: 1 };
    const HALF_STEP_INTERVAL_MS = 150; // 按住 A / D 時連續移動的間隔（與網站按住方向鍵相同）
    const held = new Set(); // 目前按住、已轉送給網站的方向鍵
    let lastHalfStep = 0;

    function isTyping(target) {
        return !!target?.closest?.('input, textarea, select, [contenteditable=""], [contenteditable="true"]');
    }

    // 轉送方向鍵給網站：網站在 document 上監聽 keydown／keyup，按住期間自行重複移動，放開時停止。
    function sendArrow(type, key) {
        document.dispatchEvent(new KeyboardEvent(type, { key, code: key, bubbles: true, cancelable: true }));
    }
    function releaseAll() {
        for (const key of held) sendArrow('keyup', key);
        held.clear();
    }

    // 網站（Vue）的 pinia store：data 有紀錄的 startTime／endTime，config.playerChart 為每行秒數與行數。
    function getStores() {
        const app = document.getElementById('app')?.__vue_app__;
        const provides = app?._context?.provides;
        if (!provides) return null;
        const pinia = Reflect.ownKeys(provides).map(key => provides[key]).find(value => value?._s instanceof Map)
            || app.config?.globalProperties?.$pinia;
        if (!pinia) return null;
        return { data: pinia._s.get('data'), config: pinia._s.get('config') };
    }
    // 心電圖播放區的元件（props 有 nowTime 與 updateTime）：nowTime 為第一行的時間，
    // updateTime 為網站跳到指定時間的函式（點趨勢圖、輸入時間時用的同一個）。
    function findPlayer() {
        const root = document.getElementById('app')?._vnode;
        const seen = new Set();
        const stack = [root];
        while (stack.length) {
            const vnode = stack.pop();
            if (!vnode || typeof vnode !== 'object' || seen.has(vnode)) continue;
            seen.add(vnode);
            const component = vnode.component;
            if (component) {
                const props = component.props;
                if (props && typeof props.updateTime === 'function' && Number.isFinite(props.nowTime)) return props;
                stack.push(component.subTree);
            }
            if (Array.isArray(vnode.children)) stack.push(...vnode.children);
        }
        return null;
    }
    function halfStep(direction) {
        const props = findPlayer();
        const stores = getStores();
        const chart = stores?.config?.playerChart;
        const start = Number(stores?.data?.startTime);
        const end = Number(stores?.data?.endTime);
        const rowSec = Number(chart?.playerSec);
        const rows = Number(chart?.ecgLength);
        if (!props || !(rowSec > 0) || !(rows > 0) || !Number.isFinite(start) || !Number.isFinite(end)) return;
        // 範圍與網站按住方向鍵時相同：第一行不早於紀錄開頭，最後一行不超過紀錄結尾。
        const latest = Math.max(start, end - rows * rowSec);
        const target = Math.min(latest, Math.max(start, props.nowTime + direction * rowSec / 2));
        if (target !== props.nowTime) props.updateTime(target);
    }

    window.addEventListener('keydown', event => {
        const arrow = ARROWS[event.code];
        const half = HALF_STEPS[event.code];
        if ((!arrow && !half) || event.ctrlKey || event.altKey || event.metaKey || isTyping(event.target)) return;
        event.preventDefault();
        event.stopPropagation();
        if (arrow) {
            if (held.has(arrow)) return; // 按住時的重複事件：網站自己會連續移動
            held.add(arrow);
            sendArrow('keydown', arrow);
            return;
        }
        const now = Date.now();
        if (event.repeat && now - lastHalfStep < HALF_STEP_INTERVAL_MS) return;
        lastHalfStep = now;
        halfStep(half);
    }, true);
    window.addEventListener('keyup', event => {
        const arrow = ARROWS[event.code];
        if (!arrow || !held.has(arrow)) return;
        event.preventDefault();
        event.stopPropagation();
        held.delete(arrow);
        sendArrow('keyup', arrow);
    }, true);
    // 按住時切換視窗收不到 keyup：一併放開，避免網站一直移動。
    window.addEventListener('blur', releaseAll);
})();
