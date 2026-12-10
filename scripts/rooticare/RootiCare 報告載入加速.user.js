// ==UserScript==
// @name         RootiCare 報告載入加速
// @namespace    https://editoreu.rooticare.com/
// @version      1.0.0
// @description  加速 VEB 很多的長時間報告：網站計算 VEB 靜態／動態活動比例時，每顆 VEB 都比對整份活動紀錄（例如 10 萬顆 × 9 千段，每次約 2 秒、載入時跑多次），改為只比對該顆所在的活動段，結果與網站相同。
// @author       Alex
// @homepageURL  https://github.com/NineKey1028/userscripts/tree/main/scripts/rooticare
// @supportURL   https://github.com/NineKey1028/userscripts/issues
// @updateURL    https://raw.githubusercontent.com/NineKey1028/userscripts/main/scripts/rooticare/RootiCare%20報告載入加速.user.js
// @downloadURL  https://raw.githubusercontent.com/NineKey1028/userscripts/main/scripts/rooticare/RootiCare%20報告載入加速.user.js
// @match        https://editor.rooticare.com/rooti-care/*
// @match        https://editoreu.rooticare.com/rooti-care/*
// @match        https://report2.rooticare.com/rooti-care/*
// @match        https://report3.rooticare.com/rooti-care/*
// @grant        none
// @inject-into  page
// ==/UserScript==

/*
 * ── 說明 ────────────────────────────────────────────
 * 安裝後自動作用，沒有按鍵或畫面。
 *
 * 原因：網站產生報告結論（setConclusions）時會呼叫 setVebPieChartData，計算 VEB 在靜態／動態活動中的比例：
 *   AF.tmsline.tagsRecord.tmsPVC.forEach(VEB => AF.actRecod.aclsData.forEach(活動段 => 落在範圍內就記下活動))
 * 計算量是「VEB 數 × 活動紀錄段數（約每分鐘一段）」；例如 6 天、10 萬顆 VEB 的報告約 9.6 億次比對，每次約 2.2 秒，
 * 而載入時 setConclusions 會跑 4～5 次（之後部分操作也會再跑），畫面因此停住十幾秒。
 *
 * 做法：在網站的 VEB 時間清單（tmsPVC）上換掉它自己的 forEach。只有遇到上面那段網站程式時才介入：
 * 每顆 VEB 先以二分搜尋找出可能包含它的活動段，暫時把 AF.actRecod.aclsData 換成只有這幾段（維持原本的順序），
 * 呼叫網站原本的處理，再換回完整的活動紀錄。判斷仍由網站自己的程式做，因此結果與原本完全相同；
 * 其他地方對這個清單的 forEach 照原樣執行。
 *
 * 網站改版後若那段程式改寫，比對不到就不會介入（等同沒裝這個腳本），不會影響結果。
 */

(function () {
    'use strict';

    const PATCHED = Symbol('rcFastVebActivity');
    const nativeForEach = Array.prototype.forEach;
    const callbackKinds = new WeakMap(); // 網站的回呼函式 → 是否為 VEB × 活動紀錄的那段程式

    // 只介入網站 setVebPieChartData 的那段：回呼同時讀取活動紀錄（aclsData）並標記睡眠（Sleeping）。
    function isActivityCallback(callback) {
        if (typeof callback !== 'function') return false;
        let kind = callbackKinds.get(callback);
        if (kind === undefined) {
            let source = '';
            try { source = Function.prototype.toString.call(callback); } catch (_) { /* 無法讀取就不介入 */ }
            kind = source.includes('aclsData') && source.includes('Sleeping') && source.includes('tmsRange');
            callbackKinds.set(callback, kind);
        }
        return kind;
    }

    // 活動紀錄的索引：依起點排序；maxLength 為最長一段的長度，用來決定往前找多遠。
    // 起訖不是數字的段落（不應出現）一律當作候選，交給網站自己判斷。
    function buildActivityIndex(segments) {
        const sorted = [];
        const always = [];
        let maxLength = 0;
        segments.forEach((segment, order) => {
            const range = segment?.tmsRange;
            const start = Number(range?.[0]);
            const end = Number(range?.[1]);
            if (!Number.isFinite(start) || !Number.isFinite(end)) { always.push(order); return; }
            sorted.push({ start, end, order });
            if (end - start > maxLength) maxLength = end - start;
        });
        sorted.sort((a, b) => a.start - b.start || a.order - b.order);
        return { segments, sorted, always, maxLength, length: segments.length };
    }

    // 可能包含 time 的活動段（原本的順序）：起點不晚於 time、且起點在 time - maxLength 之後的段落。
    function candidates(index, time) {
        const value = Number(time);
        if (!Number.isFinite(value)) return index.segments; // 無法判斷：照原本全部比對
        const { sorted } = index;
        let low = 0, high = sorted.length;
        while (low < high) {
            const mid = (low + high) >> 1;
            if (sorted[mid].start <= value) low = mid + 1; else high = mid;
        }
        const orders = index.always.slice();
        for (let i = low - 1; i >= 0 && sorted[i].start >= value - index.maxLength; i--) {
            if (sorted[i].end >= value) orders.push(sorted[i].order);
        }
        if (orders.length > 1) orders.sort((a, b) => a - b);
        return orders.map(order => index.segments[order]);
    }

    // 換掉這個 VEB 時間清單自己的 forEach（不可列舉，不影響網站比較或複製清單）。
    function patchBeatList(list, actRecord) {
        if (!Array.isArray(list) || list[PATCHED]) return;
        Object.defineProperty(list, PATCHED, { value: true });
        Object.defineProperty(list, 'forEach', {
            configurable: true,
            writable: true,
            value: function (callback, thisArg) {
                const segments = actRecord.aclsData;
                if (!isActivityCallback(callback) || !Array.isArray(segments) || segments.length < 2) {
                    return nativeForEach.call(this, callback, thisArg);
                }
                const index = buildActivityIndex(segments);
                try {
                    for (let i = 0; i < this.length; i++) {
                        if (!(i in this)) continue;
                        actRecord.aclsData = candidates(index, this[i]);
                        callback.call(thisArg, this[i], i, this);
                    }
                } finally {
                    actRecord.aclsData = segments;
                }
            },
        });
    }

    // 找到報告頁的 af（$scope.af）：含 tmsline 與 actRecod 的那個 scope。換頁後原本的 scope 會被銷毀，重新尋找。
    let afScope = null;
    function findAf() {
        if (afScope && !afScope.$$destroyed && afScope.af) return afScope.af;
        afScope = null;
        for (const element of document.querySelectorAll('.ng-scope')) {
            let scope;
            try { scope = window.angular.element(element).scope(); } catch (_) { continue; }
            if (scope?.af?.tmsline && scope.af.actRecod) { afScope = scope; return scope.af; }
        }
        return null;
    }

    // 每次 Angular 更新時檢查一次（只讀取屬性，幾乎不花時間）；網站換上新的 VEB 清單時隨即換掉它的 forEach。
    let lastSearch = 0;
    function check() {
        let af = afScope && !afScope.$$destroyed ? afScope.af : null;
        if (!af) {
            // 尚未進入報告頁：最多每 0.5 秒找一次，避免每次更新都掃描頁面。
            const now = Date.now();
            if (now - lastSearch < 500) return;
            lastSearch = now;
            af = findAf();
        }
        const list = af?.tmsline?.tagsRecord?.tmsPVC;
        if (list && af.actRecod) patchBeatList(list, af.actRecod);
    }

    function install() {
        const injector = window.angular?.element(document.body).injector?.();
        if (!injector) { setTimeout(install, 50); return; }
        const rootScope = injector.get('$rootScope');
        // 以 $watch 的取值函式在每次更新時執行 check，回傳固定值，不會觸發額外的更新。
        rootScope.$watch(() => { check(); return 0; });
    }
    install();
})();
