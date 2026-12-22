// ==UserScript==
// @name         RootiCare Report 檢查器
// @namespace    https://editoreu.rooticare.com/
// @version      2.30.0
// @description  檢查 Longest R-R 間隔、Min. / Max. / Max. sinus HR 與 ECG 平均心率、是否為全報告 ECG 平均最慢 / 最快、Longest R-R 與 ECG 最長間隔是否一致、Max. sinus 的 S / V 標籤、VT 心率範圍低於 100 bpm、Event Tags 間隔小於 1 分鐘（縮圖重疊）、每日 AF 均為 100% 時 AF 與整體的 Min / Avg HR 是否一致，以及 Specifics Note / Summary 雙向一致性。
// @author       Alex
// @homepageURL  https://github.com/NineKey1028/userscripts/tree/main/scripts/rooticare
// @supportURL   https://github.com/NineKey1028/userscripts/issues
// @updateURL    https://raw.githubusercontent.com/NineKey1028/userscripts/main/scripts/rooticare/RootiCare%20Report%20檢查器.user.js
// @downloadURL  https://raw.githubusercontent.com/NineKey1028/userscripts/main/scripts/rooticare/RootiCare%20Report%20檢查器.user.js
// @match        https://editor.rooticare.com/rooti-care/*
// @match        https://editoreu.rooticare.com/rooti-care/*
// @match        https://report2.rooticare.com/rooti-care/*
// @match        https://report3.rooticare.com/rooti-care/*
// @run-at       document-idle
// @grant        none
// ==/UserScript==

// 使用教學：開啟 RootiCare Report 預覽，腳本會自動檢查報告並顯示異常提示。
// 檢查項目：Longest R-R 與實際間隔、Min. / Max. / Max. sinus HR 與 ECG 平均、Min. / Max. / Max. sinus 是否為全報告平均最慢 / 最快、Longest R-R 與 ECG 最長間隔、Max. sinus 標籤、VT 心率範圍、Event Tags 間隔、全程 AF 的 Min / Avg HR，以及 Specifics Note / Summary 雙向一致性。
// HR 平均：取 ECG 片段內各間隔顯示 BPM 的平均，與標題數字相差超過 toleranceBpm（±10）才提示。
// 平均最快 / 最慢：其他 ECG 片段平均比 Min. HR 慢、或比 Max. HR / Max. sinus 快超過 toleranceBpm 才提示；Max. sinus 只與無 S / V 標籤、且非 AF 的片段比較（片段內有 AF 圖示即為 AF；沒有圖示時再以時間軸 AF 時段判斷，同標註快捷鍵）。
// VT 提示條件：可讀取的 HR 範圍全部低於 100 bpm。
// Event Tags：兩個 tag 時間相差不到 1 分鐘時，縮圖會重疊，於較晚的 tag 提示與前一個 tag 相隔幾秒。
// 全程 AF：每日 AFib（含 End Buffer）比例均為 100% 時，Longest AFib 的 HR Range 下限與 Avg HR 應等於 GENERAL 的 Min. HR 與 Avg. HR，數字不同即提示；任一天未滿 100% 則不檢查。
// 點擊提示旁的箭頭：跳至對應 ECG；R-R 與 Min. / Max. / Max. sinus 平均更慢 / 更快提示的時間按鈕可複製目標時間。
// 報告內容更新後會重新檢查；提示供人工核對使用，不會修改報告內容。

(() => {
    'use strict';

    // 檢查目標以網站範本屬性定位；時間上限用於排除異常間隔，visibleMargin 保留提示與視窗邊界距離。
    const CONFIG = {
        indicatorId: 'rooticare-report-checker-indicator',
        maxSinusIndicatorId: 'rooticare-report-checker-max-sinus-indicator',
        vtIndicatorId: 'rooticare-report-checker-vt-indicator',
        reportSelector: '#af-print-dialog',
        detailSelector: '.event-ecg-blk .ecgRMarker .annoDuration',
        longestRRSelector: '[ng-repeat="arrData in af.printDialog.longestRRTms track by $index"]',
        vtSelector: [
            '[ng-repeat="arrData in af.printDialog.longestVTTms track by $index"]',
            '[ng-repeat="arrData in af.printDialog.fastestAvgVTTms track by $index"]',
            '[ng-repeat="arrData in af.printDialog.firstVT track by $index"]',
            '[ng-repeat="pageData in af.printPartitionData.vtData track by $index"] [ng-repeat="arrData in pageData track by $index"]',
        ].join(', '),
        vtStatSelector: `[ng-show="checkEventStat('vt', arrData.tms)"]`,
        maxSinusSelector: '[ng-show="af.record.maxSinusHR.time > 0"]',
        // Event Tags 首頁與分頁卡片；兩個 tag 相差小於 eventTagGapSeconds 秒時縮圖重疊。
        eventTagSelector: [
            '[ng-repeat="arrData in af.printDialog.firstTag track by $index"]',
            '[ng-repeat="pageData in af.printPartitionData.tagData track by $index"] [ng-repeat="arrData in pageData track by $index"]',
        ].join(', '),
        eventTagGapSeconds: 60,
        // 全程 AF 檢查：每日 AFib 列、GENERAL 的 Avg. HR 數值格，以及 Longest AFib 卡片。
        afDailyRowSelector: '[ng-repeat="data in af.afibForm track by $index"]',
        overallAvgHRSelector: '.info-row > [ng-if="af.record.avgHR > 0"]',
        longestAFSelector: '[ng-repeat="arrData in af.printDialog.longestAfTms track by $index"]',
        // Min. / Max. / Max. sinus HR 卡片；label 用於提示文字，toleranceBpm 為可容許的 ± 差距，
        // extreme 表示該值應為全報告 ECG 平均最慢（slowest）或最快（fastest），sinusOnly 只與無 S / V 標籤的片段比較。
        hrCards: [
            { label: 'Min. HR', selector: '[ng-show="af.record.minHR.time > 0"]', toleranceBpm: 10, extreme: 'slowest' },
            { label: 'Max. HR', selector: '[ng-show="af.record.maxHR.time > 0"]', toleranceBpm: 10, extreme: 'fastest' },
            { label: 'Max. sinus', selector: '[ng-show="af.record.maxSinusHR.time > 0"]', toleranceBpm: 10, extreme: 'fastest', sinusOnly: true },
        ],
        maxIntervalMs: 10000,
        debounceMs: 250,
        visibleMargin: 48,
    };

    // 單一 R-R / Max. sinus 提示各保留節點；VT 與 Specifics 可有多筆，以陣列保存提示及其跳轉目標。
    let indicator;
    let maxSinusIndicator;
    let vtIndicators = [];
    let specificsIndicators = [];
    let hrIndicators = [];
    let tagIndicators = [];
    let observer;
    let scanTimer;
    let target = null;
    let maxSinusTarget = null;
    let targetInterval = 0;
    let reportInterval = 0;
    let targetTimestamp = '';

    // 從報告標題擷取帶 s / sec / secs 單位的秒數；未找到時回傳 NaN。
    // 同時支援千分位及逗號小數，讓後續比較使用數值而非顯示字串。
    function parseReportSeconds(text) {
        const match = text.match(/([\d.,]+)\s*(?:sec|secs|s)\b/i);
        if (!match) return NaN;
        let value = match[1];
        if (value.includes(',') && value.includes('.')) {
            value = value.replaceAll(',', '');
        } else if (value.includes(',')) {
            value = /,\d{1,2}$/.test(value) ? value.replace(',', '.') : value.replaceAll(',', '');
        }
        return Number(value);
    }

    // 掃描最長、最快平均、首筆與分頁 VT 卡片，回傳需提示的 ECG 與 HR 上下限。
    // 只接受可見統計列中格式完整且上限小於 100 bpm 的範圍；缺資料或範圍不合理時略過。
    function getLowVTHeartRateFindings(report) {
        const findings = [...report.querySelectorAll(CONFIG.vtSelector)]
            .map(card => {
                const ecg = card.querySelector('.event-ecg-blk');
                const stat = card.querySelector(CONFIG.vtStatSelector);
                if (!ecg || !stat || stat.classList.contains('ng-hide')) return null;

                // 直接讀取 HR 範圍，避免受翻譯文字或平均心率影響。
                // 逐一解析數值元素，避免 bpm 與下一個標題串接後無法辨識。
                const match = [...stat.querySelectorAll('b')]
                    .map(value => (value.textContent || '').trim().match(/^(\d+(?:[.,]\d+)?)\s*[-–—]\s*(\d+(?:[.,]\d+)?)\s*bpm$/i))
                    .find(Boolean);
                if (!match) return null;
                const minHr = Number(match[1].replace(',', '.'));
                const maxHr = Number(match[2].replace(',', '.'));
                if (!Number.isFinite(minHr) || !Number.isFinite(maxHr) ||
                    minHr < 0 || minHr > maxHr || maxHr >= 100) return null;
                return { ecg, minHr, maxHr };
            })
            .filter(Boolean);
        return findings;
    }

    // 以最後一個診斷文字欄作為 Summary，執行 Note → Summary 與 Specifics 摘要 → Note 的雙向比對。
    // 比較時統一全半形、大小寫、空白與部分標點；顯示提示時仍保留原始 Note 文字。
    function getMissingSpecificsFindings(report) {
        // 正向比對：每張 Specifics 卡片的 Note 都應出現在 Summary，缺漏時將箭頭指向該 ECG。
        // 優先取內容含「Specifics:」的診斷欄；報告後方可能另有結論欄（如義大利文 CONCLUSIONI），
        // 不能固定取最後一個，找不到 Specifics 標題時才退回最後一個欄位。
        const summaries = [...report.querySelectorAll('.diagnosis-textarea-blk textarea')];
        const summary = summaries.find(field =>
            /^\s*(?:[-•]\s*)?Specifics\s*[:：]/im.test(field.value || field.textContent || ''))
            || summaries[summaries.length - 1];
        if (!summary) return [];
        const normalize = text => text.replace(/\s+/g, ' ').trim();
        const normalizeForComparison = text => normalize(text)
            .normalize('NFKC')
            .toLocaleLowerCase()
            .replace(/[.,;:!?()\[\]{}]+/g, ' ')
            .replace(/\s+/g, ' ')
            .trim();
        // Summary 會以逗號串接多則 Note，且可能省略各則末尾的句點。
        const summaryText = normalizeForComparison(summary.value || summary.textContent || '');
        // 首筆 Specifics 與分頁卡片皆可透過此操作屬性定位。
        const cards = [...report.querySelectorAll('.print-page-content-blk')]
            .filter(card => card.querySelector(`[ng-click^="editSelectGain('specific',"]`));
        const findings = cards
            .flatMap(card => {
                const note = normalize(card.querySelector('.event-ecg-header-blk p.print-hr-text b')?.textContent || '');
                if (!note || summaryText.includes(normalizeForComparison(note))) return [];
                return [{ target: card.querySelector('.event-ecg-blk') || card, note }];
            });

        // 只比對明確標為 Specifics 的區段，避免混入其他摘要內容。
        const sections = [];
        let section = null;
        for (const line of (summary.value || summary.textContent || '').split(/\r?\n/)) {
            const heading = line.match(/^\s*(?:[-•]\s*)?Specifics\s*[:：]\s*(.*)$/i);
            if (heading) {
                section = heading[1];
                sections.push(section);
            } else if (section !== null) {
                if (!line.trim() || /^\s*(?:[-•]|Reported by\s*:)/i.test(line)) {
                    section = null;
                } else {
                    section += ' ' + line.trim();
                    sections[sections.length - 1] = section;
                }
            }
        }
        const notes = cards.map(card => normalizeForComparison(
            card.querySelector('.event-ecg-header-blk p.print-hr-text b')?.textContent || ''));
        // 反向比對：Summary 的 Specifics 子句應可在至少一張 Note 中找到；以正規化文字去除重複提示。
        const seen = new Set();
        // 將逗號視為 Note 或子句的分隔，但保留數字中的小數標點。
        for (const sectionText of sections) {
            const items = sectionText.split(/(?<!\d)[,;，；]|[,;，；](?!\d)|[.。](?=\s|$)/);
            for (const item of items) {
                const note = normalize(item);
                const key = normalizeForComparison(note);
                if (!key || /^(?:none|none found|n\/a|無|无)$/.test(key) || seen.has(key)) continue;
                seen.add(key);
                if (notes.some(text => ` ${text} `.includes(` ${key} `))) continue;
                findings.push({ target: summary, note, reverse: true });
            }
        }
        return findings;
    }

    // 取得報告 Longest R-R 的比較基準，並保留該項目所屬 ECG 清單。
    // 先取該清單實際間隔的最大毫秒值；沒有間隔資料才退回標題秒數，避免截位造成誤報。
    function getReportIntervalInfo(report, intervals) {
        // 以 Angular 範本屬性定位心電圖片段，避免依賴報告語言。
        // 優先讀取實際毫秒值，避免使用標題截短後的秒數。
        const rrCards = [...report.querySelectorAll(CONFIG.longestRRSelector)];
        const rrEcgs = rrCards.flatMap(card => [...card.querySelectorAll('.event-ecg-blk')]);
        const rrIntervals = intervals.filter(item => rrEcgs.includes(item.ecg));
        if (rrIntervals.length) {
            const milliseconds = Math.max(...rrIntervals.map(item => item.milliseconds));
            return { seconds: milliseconds / 1000, milliseconds, sourceEcgs: rrEcgs };
        }

        // 缺少間隔標註時，只讀取已定位片段內的指標段落。
        const seconds = Math.max(...rrCards.flatMap(card =>
            [...card.querySelectorAll('.event-ecg-header-blk p')]
                .map(item => parseReportSeconds(item.textContent || '')))
            .filter(Number.isFinite));
        return { seconds: Number.isFinite(seconds) ? seconds : NaN, sourceEcgs: rrEcgs };
    }

    // 判斷間隔文字的前一搏是否也繪在同一片段內。
    // 原站 ecgRMarker 的第一個間隔沒有片段內前一搏，改用 idxAdjust 顯示；該值由 getDurationDiff
    // 在整段取回資料中找前一搏，不檢查中間是否為無資料區或錄製起點，片段靠近錄製頭尾時會得到數秒的假間隔。
    // 這種間隔的前一搏不在片段內，無法從報告核對，因此不納入比較；片段內兩搏之間的長停頓仍照常計算。
    // 片段內完全沒有心搏標籤（如 Measurement 頁的卡尺量測數值）時，間隔文字不是 R-R，一律不納入。
    function hasPreviousBeatInStrip(label, marker) {
        const beats = [...marker.querySelectorAll('.annoText')];
        if (!beats.length) return false;
        // d3 綁定資料：間隔文字為右側心搏索引，心搏文字為 { index, type }。
        const beatIndexes = beats.map(beat => Number(beat.__data__?.index)).filter(Number.isFinite);
        const labelIndex = Number(label.__data__);
        if (typeof label.__data__ === 'number' && Number.isFinite(labelIndex) && beatIndexes.length) {
            return beatIndexes.some(index => index < labelIndex);
        }
        // 沒有綁定資料時改用座標：片段內間隔的 px 位於兩搏中點，邊界間隔的 px 在第一搏左側。
        const px = Number(label.getAttribute('px'));
        const beatXs = beats.map(beat => Number(beat.getAttribute('x'))).filter(Number.isFinite);
        if (!Number.isFinite(px) || !beatXs.length) return true;
        return px > Math.min(...beatXs);
    }

    // 讀取報告畫面上的間隔與 BPM，回傳 ECG、標題及統一為毫秒的間隔值。
    // 數字格式、範圍與換算心率皆須合理，避免將量測文字或其他標註誤當成 R-R 間隔。
    function getDisplayedIntervals(report) {
        const intervals = [];
        for (const label of report.querySelectorAll(CONFIG.detailSelector)) {
            const rawInterval = label.childNodes[0]?.textContent.trim() || '';
            const rawBpm = label.querySelector('tspan')?.textContent.trim() || '';
            if (!/^\d+(?:[.,]\d+)?$/.test(rawInterval) || !/^\d+(?:\.\d+)?$/.test(rawBpm)) continue;

            const marker = label.closest('.ecgRMarker');
            const ecg = marker?.closest('.event-ecg-blk');
            if (!ecg || !hasPreviousBeatInStrip(label, marker)) continue;

            // 統一換算為毫秒；逗號小數格式如 2,83 秒，換算為 2830 ms。
            const milliseconds = Number(rawInterval.replace(',', '.')) *
                (Number(rawInterval.replace(',', '.')) < 100 ? 1000 : 1);
            if (!Number.isFinite(milliseconds) || milliseconds <= 0 || milliseconds > CONFIG.maxIntervalMs) continue;
            const bpm = Number(rawBpm);
            // 用 60000 / 間隔毫秒交叉檢查顯示 BPM，容許取整與顯示誤差；差距過大時不納入比較。
            const calculatedBpm = 60000 / milliseconds;
            if (!Number.isFinite(bpm) || Math.abs(calculatedBpm - bpm) > Math.max(2.5, calculatedBpm * 0.08)) continue;

            const card = ecg?.closest('.print-page-content-blk');
            const title = card?.querySelector('.event-ecg-header-blk')?.innerText
                ?.trim().replace(/\s+/g, ' ') || 'Report ECG';
            intervals.push({ ecg, title, milliseconds });
        }
        return intervals;
    }

    // 讀取單一 ECG 卡片內、前一搏也在片段中的 R-R 間隔，回傳毫秒與顯示 BPM。
    // 格式與範圍檢查同 getDisplayedIntervals；卡片有多個片段時只取第一個有間隔的，避免重複計算。
    function getStripIntervals(card) {
        for (const marker of card.querySelectorAll('.event-ecg-blk .ecgRMarker')) {
            const intervals = [];
            for (const label of marker.querySelectorAll('.annoDuration')) {
                const rawInterval = label.childNodes[0]?.textContent.trim() || '';
                const rawBpm = label.querySelector('tspan')?.textContent.trim() || '';
                if (!/^\d+(?:[.,]\d+)?$/.test(rawInterval) || !/^\d+(?:\.\d+)?$/.test(rawBpm)) continue;
                if (!hasPreviousBeatInStrip(label, marker)) continue;
                const value = Number(rawInterval.replace(',', '.'));
                const milliseconds = value * (value < 100 ? 1000 : 1);
                if (!Number.isFinite(milliseconds) || milliseconds <= 0 || milliseconds > CONFIG.maxIntervalMs) continue;
                intervals.push({ milliseconds, bpm: Number(rawBpm) });
            }
            if (intervals.length) return intervals;
        }
        return [];
    }

    // 取 ECG 上逐搏顯示 BPM 的平均；不用平均 R-R 換算，因為心搏位置標錯時總時間不變，
    // 平均 R-R 仍會等於報告值而漏抓，逐搏 BPM 則會因異常短 / 長間隔而偏離。
    function averageBpm(intervals) {
        return intervals.reduce((sum, item) => sum + item.bpm, 0) / intervals.length;
    }

    // AF 時段判斷沿用「RootiCare 標註快捷鍵」Max HR sinus「排除 AF 時段」的做法：
    // AF 時段取自時間軸的 tmsAFs（每筆代表該秒起 60 秒；不含已儲存的 AF 編輯，故優先看 AF 圖示），再加上 AF 編輯中尚未儲存的區段，
    // 合併成不重疊的區段；10 秒心電圖與任一區段重疊即視為 AF 片段。
    const HR_STRIP_SECONDS = 10;
    const AF_BLOCK_SECONDS = 60;
    // 時間值可能是數字或含 startTime / tms 等欄位的物件；陣列取第一筆。無法解析時回傳 null。
    function toEventTime(value) {
        if (Array.isArray(value)) value = value[0];
        if (value && typeof value === 'object') value = value.startTime ?? value.dataTime ?? value.tagTime ?? value.tms ?? value.time;
        const time = Number(value);
        return Number.isFinite(time) ? time : null;
    }
    function mergeRanges(ranges) {
        const sorted = ranges.filter(([start, end]) => Number.isFinite(start) && Number.isFinite(end) && end > start)
            .sort((a, b) => a[0] - b[0]);
        const merged = [];
        for (const [start, end] of sorted) {
            const last = merged[merged.length - 1];
            if (last && start <= last[1]) last[1] = Math.max(last[1], end);
            else merged.push([start, end]);
        }
        return merged;
    }
    // 從報告所在的 Angular scope 往上找網站 AF 控制器的 af 物件；頁面沒有 Angular 時回傳 null。
    function getAFScope(report) {
        if (!window.angular) return null;
        let scope;
        try { scope = window.angular.element(report).scope?.(); } catch (_) { return null; }
        while (scope && !scope.af) scope = scope.$parent;
        return scope?.af || null;
    }
    function getAFRanges(af) {
        const ranges = [];
        const blocks = af?.tmsline?.tagsRecord?.tmsAFs;
        if (Array.isArray(blocks)) {
            for (const value of blocks) {
                const start = Number(value);
                ranges.push([start, start + AF_BLOCK_SECONDS]);
            }
        }
        const edited = af?.afEditing?.data;
        if (Array.isArray(edited)) {
            for (const range of edited) ranges.push([Number(range?.start), Number(range?.end)]);
        }
        return mergeRanges(ranges);
    }
    // 報告各卡片以 ng-repeat 的 arrData（或 currentData）帶入事件時間；由 ECG 的 scope 往上找第一個可解析的時間。
    function getStripTime(ecg) {
        if (!window.angular) return null;
        let scope;
        try { scope = window.angular.element(ecg).scope?.(); } catch (_) { return null; }
        for (let depth = 0; scope && depth < 12; depth += 1, scope = scope.$parent) {
            for (const key of ['arrData', 'currentData']) {
                if (!Object.prototype.hasOwnProperty.call(scope, key)) continue;
                const time = toEventTime(scope[key]);
                if (time !== null) return time;
            }
        }
        return null;
    }
    // 二分搜尋第一個結束時間晚於心電圖起點的區段，再看它是否早於心電圖終點開始。
    function overlapsAF(start, afRanges) {
        if (start === null || !afRanges.length) return false;
        let low = 0, high = afRanges.length;
        while (low < high) {
            const mid = (low + high) >> 1;
            if (afRanges[mid][1] <= start) low = mid + 1; else high = mid;
        }
        return low < afRanges.length && afRanges[low][0] < start + HR_STRIP_SECONDS;
    }

    // 網站在 AF 時段的心電圖上畫 AF 圖示（image.af-icon，圖檔 icon_AFibMark）；標註快捷鍵按 B 只以樣式隱藏，元素仍在。
    const AF_ICON_SELECTOR = 'image.af-icon, image[href*="icon_AFibMark"], image[*|href*="icon_AFibMark"]';
    function hasAFIcon(ecg) {
        try { return Boolean(ecg.querySelector(AF_ICON_SELECTOR)); } catch (_) {
            // 部分瀏覽器不支援 *| 命名空間選擇器時，退回不含它的寫法。
            return Boolean(ecg.querySelector('image.af-icon, image[href*="icon_AFibMark"]'));
        }
    }

    // 收集報告內每個 ECG 片段的平均心率、S / V 標籤與是否為 AF 片段，供平均最快 / 最慢比較；無可讀間隔的片段略過。
    // AF 片段以畫面上的 AF 圖示為準：時間推算用的 tmsAFs 不含已儲存的 AF 編輯（afRangeModified），會漏掉手動加上的 AF；
    // 沒有圖示時才退回時間推算，保留 AF 編輯中尚未儲存區段的判斷。
    function getReportStripAverages(report) {
        const afRanges = getAFRanges(getAFScope(report));
        return [...report.querySelectorAll('.event-ecg-blk')].flatMap(ecg => {
            const intervals = getStripIntervals(ecg);
            if (!intervals.length) return [];
            const hasSV = [...ecg.querySelectorAll('text')]
                .some(item => ['S', 'V'].includes(item.textContent.trim()));
            const title = ecg.closest('.print-page-content-blk')?.querySelector('.event-ecg-header-blk')?.innerText
                ?.trim().replace(/\s+/g, ' ') || 'Report ECG';
            const isAF = hasAFIcon(ecg) || overlapsAF(getStripTime(ecg), afRanges);
            return [{ ecg, title, average: averageBpm(intervals), hasSV, isAF }];
        });
    }

    // 比對 Min. / Max. / Max. sinus HR 標題數字與 ECG 平均心率、是否為全報告 ECG 平均最慢 / 最快，
    // 以及 Longest R-R 標題秒數與 ECG 最長間隔。標題或 ECG 間隔無法讀取時略過，不以缺資料視為異常。
    function getHeartRateMismatchFindings(report) {
        const findings = [];
        const headerText = card => (card.querySelector('.event-ecg-header-blk')?.innerText || '').replace(/\s+/g, ' ');
        const hrCards = CONFIG.hrCards.map(config => ({
            ...config,
            // 摘要列也使用相同 ng-show，須同時存在 ECG 容器才視為目標。
            card: [...report.querySelectorAll(config.selector)].find(item => item.querySelector('.event-ecg-blk')),
        }));
        const hrCardEcgs = hrCards.flatMap(({ card }) => card ? [...card.querySelectorAll('.event-ecg-blk')] : []);
        // 比較對象排除三張 HR 卡片自身的 ECG。
        const otherStrips = getReportStripAverages(report).filter(strip => !hrCardEcgs.includes(strip.ecg));

        for (const { label, card, toleranceBpm, extreme, sinusOnly } of hrCards) {
            if (!card) continue;
            const reportedMatch = [...headerText(card).matchAll(/(\d+(?:[.,]\d+)?)\s*bpm/gi)].pop();
            const reported = Number(reportedMatch?.[1].replace(',', '.'));
            if (!Number.isFinite(reported)) continue;

            const intervals = getStripIntervals(card);
            if (intervals.length) {
                const average = averageBpm(intervals);
                if (Math.abs(average - reported) > toleranceBpm) {
                    findings.push({
                        target: card.querySelector('.event-ecg-blk'),
                        message: `${label} ${reported} ≠ ECG 平均 ${average.toFixed(1)} bpm`,
                    });
                }
            }

            // 找出超出報告值 ± 容許差距、且最極端的其他片段；每張卡片最多提示一筆，箭頭指向該片段。
            const slowest = extreme === 'slowest';
            const outlier = otherStrips
                // Max. sinus 只比較竇性片段：排除含 S / V 標籤與 AF 時段的片段。
                .filter(strip => !(sinusOnly && (strip.hasSV || strip.isAF)))
                .filter(strip => slowest
                    ? strip.average < reported - toleranceBpm
                    : strip.average > reported + toleranceBpm)
                .reduce((best, strip) => !best || (slowest ? strip.average < best.average : strip.average > best.average)
                    ? strip : best, null);
            if (!outlier) continue;
            findings.push({
                target: outlier.ecg,
                // 訊息只保留數值比較，ECG 時間改由時間按鈕顯示並可點擊複製。
                message: `${label} ${reported} ${slowest ? '>' : '<'} ECG ${outlier.average.toFixed(1)} bpm`,
                timestamp: extractTimestamp(outlier.title),
            });
        }

        // Longest R-R 可有多張卡片，各自比對標題秒數與片段內最長間隔；標題可能四捨五入或截位，兩者皆接受。
        for (const card of report.querySelectorAll(CONFIG.longestRRSelector)) {
            const text = headerText(card);
            const reportedSeconds = parseReportSeconds(text);
            const intervals = getStripIntervals(card);
            if (!Number.isFinite(reportedSeconds) || !intervals.length) continue;
            const longest = intervals.reduce((best, item) => item.milliseconds > best.milliseconds ? item : best);
            const decimals = (text.match(/([\d.,]+)\s*(?:sec|secs|s)\b/i)?.[1].split(/[.,]/)[1] || '').length;
            const scale = 10 ** decimals;
            const seconds = longest.milliseconds / 1000;
            const candidates = [Math.round(seconds * scale), Math.floor(seconds * scale + 1e-9)];
            if (candidates.includes(Math.round(reportedSeconds * scale))) continue;
            findings.push({
                target: card.querySelector('.event-ecg-blk'),
                message: `Longest R-R 報告 ${reportedSeconds.toFixed(decimals)}s ≠ ECG 最長 ${seconds.toFixed(Math.max(decimals, 2))}s（${longest.bpm} bpm）`,
            });
        }
        return findings;
    }

    // 每日 AFib（含 End Buffer）比例均為 100% 時，全程皆為 AF，Longest AFib 的 Min / Avg HR 應與 GENERAL 相同。
    // 任一天未滿 100%、沒有每日資料或數值無法讀取時略過。
    function getFullAFHeartRateFindings(report) {
        // 記錄天數不固定，但網站表格固定 9 列：天數較少時多餘的列沒有儲存格，須先排除；每列最後一格為比例。
        const percentages = [...report.querySelectorAll(CONFIG.afDailyRowSelector)]
            .map(row => [...row.querySelectorAll('.info-cell')].pop()?.textContent.trim())
            .filter(text => text !== undefined);
        if (!percentages.length || !percentages.every(text => /^100(?:[.,]0+)?\s*%$/.test(text))) return [];
        // 天數較多時，超出表格的天數不會顯示，改由網站的每日資料以相同算式（AF 秒數 / 當日記錄秒數，取一位小數）判斷。
        const dailyTags = getAFScope(report)?.dailyAFTags;
        const hiddenDays = Array.isArray(dailyTags) ? dailyTags.slice(percentages.length) : [];
        if (hiddenDays.some(day => day?.duration > 0 &&
            !(Number((day.dailyDuration / day.duration * 100).toFixed(1)) >= 100))) return [];

        const parseBpm = text => {
            const match = (text || '').trim().match(/^(\d+(?:[.,]\d+)?)\s*bpm$/i);
            return match ? Number(match[1].replace(',', '.')) : NaN;
        };
        // Min. HR 數值格沒有專屬屬性；以同一區塊的 Max. sinus 列定位，其前一列固定為 Min. HR。
        const avgCell = report.querySelector(CONFIG.overallAvgHRSelector);
        const minRow = avgCell?.closest('.record-blk')
            ?.querySelector(`.info-row${CONFIG.maxSinusSelector}`)?.previousElementSibling;
        const overallAvg = parseBpm(avgCell?.textContent);
        const overallMin = parseBpm(minRow?.lastElementChild?.textContent);

        // longestAfTms 另有不含標題的重複節點，取有標題且有 ECG 的卡片。
        const card = [...report.querySelectorAll(CONFIG.longestAFSelector)]
            .find(item => item.querySelector('.event-ecg-header-blk') && item.querySelector('.event-ecg-blk'));
        if (!card) return [];
        const values = [...card.querySelectorAll('.event-ecg-header-blk b')].map(item => item.textContent.trim());
        const range = values
            .map(text => text.match(/^(\d+(?:[.,]\d+)?)\s*[-–—]\s*\d+(?:[.,]\d+)?\s*bpm$/i))
            .find(Boolean);
        const afMin = range ? Number(range[1].replace(',', '.')) : NaN;
        const afAvg = values.map(parseBpm).find(Number.isFinite) ?? NaN;

        return [
            { label: 'Min', reportLabel: 'Min. HR', af: afMin, overall: overallMin },
            { label: 'Avg', reportLabel: 'Avg. HR', af: afAvg, overall: overallAvg },
        ]
            .filter(item => Number.isFinite(item.af) && Number.isFinite(item.overall) && item.af !== item.overall)
            .map(item => ({
                target: card.querySelector('.event-ecg-blk'),
                message: `AF ${item.label} ${item.af} ≠ ${item.reportLabel} ${item.overall} bpm`,
            }));
    }

    // 依時間排序 Event Tags，相鄰兩個 tag 相差小於 eventTagGapSeconds 時，於較晚的 tag 提示。
    // 時間取自卡片 scope 的 arrData.tms（秒）；讀不到時間的卡片略過。編號取標題開頭數字，沒有時用排列順序。
    function getCloseEventTagFindings(report) {
        const tags = [...report.querySelectorAll(CONFIG.eventTagSelector)]
            .map((card, index) => {
                const ecg = card.querySelector('.event-ecg-blk');
                const time = ecg ? getStripTime(ecg) : null;
                if (time === null) return null;
                const title = (card.querySelector('.event-ecg-header-blk')?.innerText || '').trim().replace(/\s+/g, ' ');
                return { ecg, time, number: title.match(/^(\d+)\b/)?.[1] || String(index + 1), timestamp: extractTimestamp(title) };
            })
            .filter(Boolean)
            .sort((a, b) => a.time - b.time);
        const findings = [];
        for (let index = 1; index < tags.length; index += 1) {
            const previous = tags[index - 1];
            const current = tags[index];
            const gap = current.time - previous.time;
            if (gap >= CONFIG.eventTagGapSeconds) continue;
            findings.push({
                target: current.ecg,
                message: `Event Tag ${current.number} 與 ${previous.number} 相隔 ${Math.round(gap)} 秒`,
                timestamp: current.timestamp,
            });
        }
        return findings;
    }

    // 定位 Max. sinus 的 ECG，收集畫面中出現的 S / V 標籤並去重。
    // 只檢查既有顯示標籤，沒有 S / V 時回傳 null，不以心率推測分類。
    function getMaxSinusTagFinding(report) {
        // 摘要列也使用相同 ng-show，須同時存在 ECG 容器才視為目標。
        const card = [...report.querySelectorAll(CONFIG.maxSinusSelector)]
            .find(item => item.querySelector('.event-ecg-blk'));
        const ecg = card?.querySelector('.event-ecg-blk');
        if (!ecg) return null;

        const tags = [...new Set([...ecg.querySelectorAll('text')]
            .map(item => item.textContent.trim())
            .filter(text => text === 'S' || text === 'V'))];
        return tags.length ? { ecg, tags } : null;
    }

    // 依固定 ID 重用或建立提示，避免每次掃描重複註冊相同節點。
    // 提示包含訊息、可選的時間按鈕與跳轉箭頭；點擊時解析最新目標，避免閉包保留舊 ECG。
    function ensureIndicator(id, withTimestamp) {
        let element = document.getElementById(id);
        if (!element) {
            element = document.createElement('div');
            element.id = id;
            element.className = 'rooticare-report-checker-indicator';
            element.setAttribute('role', 'status');
            element.setAttribute('aria-live', 'polite');
            // 保留按鈕點擊功能，並將按鈕上方的滾輪操作用於捲動報告。
            element.addEventListener('wheel', event => {
                if (event.ctrlKey) return;
                // 由報告節點向上尋找實際可捲動容器；找不到才改用文件捲動根節點。
                let scroller = document.querySelector(CONFIG.reportSelector);
                while (scroller) {
                    const overflow = getComputedStyle(scroller).overflowY;
                    if (/(auto|scroll)/.test(overflow) && scroller.scrollHeight > scroller.clientHeight) break;
                    scroller = scroller.parentElement;
                }
                scroller ||= document.scrollingElement;
                if (!scroller) return;
                event.preventDefault();
                // wheel 的 deltaMode 可能是像素、行或頁，先換算尺度再捲動；Ctrl + 滾輪保留瀏覽器原生用途。
                const scale = event.deltaMode === 1 ? 16
                    : event.deltaMode === 2 ? scroller.clientHeight : 1;
                scroller.scrollBy({ top: event.deltaY * scale, left: event.deltaX * scale, behavior: 'instant' });
            }, { passive: false });
            document.body.appendChild(element);
        }

        // 檢查提示內部結構，只有按鈕缺失、排列不符或時間欄需求改變時重建，避免每次掃描洗掉事件。
        if (element.querySelector('.arrow')?.tagName !== 'BUTTON' ||
            !element.querySelector('.arrow svg') ||
            element.lastElementChild !== element.querySelector('.arrow') ||
            element.querySelector('.jump') ||
            Boolean(element.querySelector('.timestamp')) !== withTimestamp) {
            element.innerHTML = `<span class="message"></span>${withTimestamp ? '<button class="timestamp" type="button" title="點擊複製目標時間"></button>' : ''}<button class="arrow" type="button" title="跳至對應 ECG" aria-label="跳至對應 ECG"><svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" focusable="false"><path d="M3 8H13M8 3L13 8L8 13" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg></button>`;
            element.querySelector('.arrow').addEventListener('click', () => {
                // 固定提示從最新狀態取目標，多筆提示從目前陣列查 ID；目標已卸載時不跳轉。
                const resolvedTarget = id === CONFIG.indicatorId ? target
                    : id === CONFIG.maxSinusIndicatorId ? maxSinusTarget
                        : [...vtIndicators, ...specificsIndicators, ...hrIndicators, ...tagIndicators].find(item => item.element.id === id)?.target;
                if (!resolvedTarget?.isConnected) return;
                // 尊重使用者的減少動態效果設定；正常模式平滑捲動，減少動態時立即定位。
                const behavior = matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth';
                resolvedTarget.scrollIntoView({ behavior, block: 'center', inline: 'nearest' });
            });
            if (withTimestamp) element.querySelector('.timestamp').addEventListener('click', copyTargetTimestamp);
        }
        return element;
    }

    // 只插入一次提示樣式；採固定定位，提示位置由 positionIndicator 統一計算。
    // 提示外框不攔截滑鼠，時間與箭頭按鈕另開啟點擊，以減少對報告閱讀的干擾。
    function installStyle() {
        if (document.getElementById(`${CONFIG.indicatorId}-style`)) return;
        const style = document.createElement('style');
        style.id = `${CONFIG.indicatorId}-style`;
        style.textContent = `
            .rooticare-report-checker-indicator {
                position: fixed;
                left: 10px;
                z-index: 2147483000;
                display: none;
                align-items: center;
                gap: 6px;
                width: max-content;
                max-width: calc(100vw - 20px);
                padding: 5px 7px;
                border: 1px solid #d7873e;
                border-radius: 6px;
                background: rgba(255, 247, 225, .97);
                box-shadow: 0 2px 10px rgba(0, 0, 0, .24);
                color: #603b16;
                font: 600 11px/1.2 Arial, sans-serif;
                pointer-events: none;
            }
            .rooticare-report-checker-indicator .message { order: 1; }
            .rooticare-report-checker-indicator .timestamp { order: 2; }
            .rooticare-report-checker-indicator .arrow {
                pointer-events: auto;
                order: 3;
                display: grid;
                place-items: center;
                flex: 0 0 16px;
                width: 16px;
                height: 18px;
                margin: 0;
                padding: 0;
                appearance: none;
                border: 1px solid rgba(211, 84, 0, .28);
                border-radius: 4px;
                background: rgba(211, 84, 0, .1);
                color: #d35400;
                font-family: Arial, sans-serif;
                font-size: 14px;
                font-weight: 700;
                line-height: 1;
                cursor: pointer;
            }
            .rooticare-report-checker-indicator .arrow svg {
                display: block;
                transform: rotate(var(--arrow-angle, 0deg));
                transform-origin: center;
            }
            .rooticare-report-checker-indicator .arrow:hover { background: rgba(211, 84, 0, .2); }
            .rooticare-report-checker-indicator .arrow:focus-visible { outline: 2px solid #d35400; outline-offset: 1px; }
            .rooticare-report-checker-indicator .message {
                flex: 0 0 auto;
                min-width: 0;
                white-space: nowrap;
            }
            .rooticare-report-checker-indicator .timestamp {
                pointer-events: auto;
                flex: 0 0 auto;
                padding: 3px 5px;
                border: 1px solid #c58a4f;
                border-radius: 4px;
                background: #fffdf7;
                color: #603b16;
                font: 600 10px/1.2 Arial, sans-serif;
                white-space: nowrap;
                cursor: pointer;
            }
            .rooticare-report-checker-indicator .timestamp:hover { background: #ffedcf; }
            .rooticare-report-checker-indicator .timestamp:disabled { opacity: .65; cursor: default; }
        `;
        (document.head || document.documentElement).appendChild(style);
    }

    // 將仍有效且可見的提示排列在視窗左側，依各自目標在報告中的位置排序。
    // 目標離開畫面時將提示靠近上下邊界並調整箭頭方向；以兩輪推移減少提示重疊。
    function positionIndicator() {
        // 只納入目標與提示都還在 DOM 且未隱藏的項目，避免舊報告節點參與排版。
        const items = [
            { target: target, element: indicator },
            { target: maxSinusTarget, element: maxSinusIndicator },
            ...vtIndicators,
            ...specificsIndicators,
            ...hrIndicators,
            ...tagIndicators,
        ].filter(item => item.target?.isConnected && item.element?.isConnected && item.element.style.display !== 'none');
        if (!items.length) return;

        const margin = CONFIG.visibleMargin;
        const viewportHeight = window.innerHeight;
        const gap = 8;
        for (const item of items) {
            const rect = item.target.getBoundingClientRect();
            const centerY = rect.top + rect.height / 2;
            // 畫面上方 / 下方的目標將提示吸附於相應邊界；畫面內的目標先以中心高度作為理想位置。
            item.anchorY = rect.bottom < 0 ? margin : rect.top > viewportHeight ? viewportHeight - margin : centerY;
            item.orderY = centerY;
            item.arrowAngle = rect.bottom < 0 ? '-45deg' : rect.top > viewportHeight ? '45deg' : '0deg';
            item.height = item.element.getBoundingClientRect().height;
        }

        // 依報告內的位置排序，讓提示上下順序與來源一致；邊界限制以第一筆及最後一筆高度計算。
        items.sort((a, b) => a.orderY - b.orderY);
        const first = items[0];
        const last = items[items.length - 1];
        const minCenter = Math.min(viewportHeight / 2, margin + first.height / 2);
        const maxCenter = Math.max(viewportHeight / 2, viewportHeight - margin - last.height / 2);
        const clamp = (value, min, max) => Math.max(min, Math.min(max, value));

        for (const item of items) {
            item.positionY = clamp(item.anchorY, minCenter, maxCenter);
        }
        // 由上往下推開相鄰提示，間距包含兩筆各自半高及額外 8 px。
        for (let index = 1; index < items.length; index += 1) {
            const previous = items[index - 1];
            const current = items[index];
            const minY = previous.positionY + previous.height / 2 + current.height / 2 + gap;
            current.positionY = Math.max(current.positionY, minY);
        }
        // 再由下往上收回超出下緣的提示，保留相鄰間距；視窗過小或提示過多時仍可能無法完全容納。
        for (let index = items.length - 1; index >= 0; index -= 1) {
            const current = items[index];
            const maxY = index === items.length - 1
                ? maxCenter
                : items[index + 1].positionY - current.height / 2 - items[index + 1].height / 2 - gap;
            current.positionY = Math.min(current.positionY, maxY);
        }

        // 寫回固定定位座標及箭頭旋轉；translateY(-50%) 讓 top 對應提示中心而非上緣。
        for (const item of items) {
            item.element.style.top = `${item.positionY}px`;
            item.element.style.transform = 'translateY(-50%)';
            item.element.querySelector('.arrow').style.setProperty('--arrow-angle', item.arrowAngle);
        }
    }

    // 從 ECG 標題擷取日期時間，支援 MM/DD/YYYY（或 DD/MM/YYYY）與 YYYY/MM/DD 兩種格式；找不到時回傳空字串。
    function extractTimestamp(title) {
        return title.match(/\b((?:\d{2}\/\d{2}\/\d{4}|\d{4}\/\d{2}\/\d{2})\s+\d{2}:\d{2}:\d{2})\b/)?.[1] || '';
    }

    // 設定提示的時間按鈕：時間存於 data-value 供複製；沒有時間時停用按鈕，仍保留跳轉功能。
    function setTimestampButton(element, timestamp) {
        const button = element.querySelector('.timestamp');
        button.dataset.value = timestamp;
        // 正在顯示「已複製」時不覆寫，待計時器還原。
        if (button.textContent !== '已複製') button.textContent = timestamp || '無時間';
        button.disabled = !timestamp;
    }

    // 複製被點擊按鈕上的目標時間；沒有時間時直接結束。
    // 優先使用 Clipboard API，失敗才用暫存 textarea 備援；成功後短暫顯示「已複製」。
    async function copyTargetTimestamp(event) {
        const button = event.currentTarget;
        const timestamp = button?.dataset.value;
        if (!timestamp) return;
        try {
            await navigator.clipboard.writeText(timestamp);
        } catch {
            // 剪貼簿 API 失敗時建立畫面外文字欄，選取後執行備援複製，再移除暫存節點。
            const temporaryInput = document.createElement('textarea');
            temporaryInput.value = timestamp;
            temporaryInput.style.cssText = 'position:fixed;left:-9999px;top:0';
            document.body.appendChild(temporaryInput);
            temporaryInput.select();
            const copied = document.execCommand('copy');
            temporaryInput.remove();
            if (!copied) return;
        }
        button.textContent = '已複製';
        // 1.2 秒後還原時間文字；按鈕已離開 DOM 時不再更新。
        setTimeout(() => {
            if (button.isConnected) button.textContent = button.dataset.value || '無時間';
        }, 1200);
    }

    // 一次掃描依序更新 Max. sinus、VT、Specifics 與 R-R 提示，各檢查互不依賴。
    // 報告關閉時清除所有提示；報告仍開啟時重用現有節點，移除已不再對應異常的提示。
    function scanReport() {
        scanTimer = null;
        const report = document.querySelector(CONFIG.reportSelector);
        // 報告不存在或不占畫面空間時，清掉提示與目標參照，避免關閉後仍看到上一次結果。
        if (!report || !report.getClientRects().length) {
            target = null;
            maxSinusTarget = null;
            targetTimestamp = '';
            indicator?.remove();
            maxSinusIndicator?.remove();
            vtIndicators.forEach(item => item.element.remove());
            indicator = null;
            maxSinusIndicator = null;
            vtIndicators = [];
            specificsIndicators.forEach(item => item.element.remove());
            specificsIndicators = [];
            hrIndicators.forEach(item => item.element.remove());
            hrIndicators = [];
            tagIndicators.forEach(item => item.element.remove());
            tagIndicators = [];
            return;
        }

        // Max. sinus 是單一提示：本次無異常時立即移除，不保留上一輪內容。
        const maxSinusFinding = getMaxSinusTagFinding(report);
        maxSinusTarget = maxSinusFinding?.ecg || null;
        if (maxSinusFinding) {
            maxSinusIndicator = ensureIndicator(CONFIG.maxSinusIndicatorId, false);
            maxSinusIndicator.querySelector('.message').textContent =
                `Max. sinus 有非 N 標籤：${maxSinusFinding.tags.join('、')}`;
            maxSinusIndicator.style.display = 'flex';
        } else {
            maxSinusIndicator?.remove();
            maxSinusIndicator = null;
        }

        // VT 可同時多筆：以本輪索引重用提示，再移除上一輪已多出來的節點。
        const vtFindings = getLowVTHeartRateFindings(report);
        const previousVTIndicators = vtIndicators;
        vtIndicators = vtFindings.map((finding, index) => {
            const element = ensureIndicator(`${CONFIG.vtIndicatorId}-${index}`, false);
            element.querySelector('.message').textContent =
                `VT HR 範圍 <100 bpm（${finding.minHr} - ${finding.maxHr} bpm）`;
            element.style.display = 'flex';
            return { target: finding.ecg, element };
        });
        previousVTIndicators.forEach(item => {
            if (!vtIndicators.some(current => current.element === item.element)) item.element.remove();
        });

        // Specifics 兩個方向的缺漏共用提示陣列；訊息依 reverse 選擇方向，箭頭指向該 Note 或 Summary。
        const previousSpecificsIndicators = specificsIndicators;
        specificsIndicators = getMissingSpecificsFindings(report).map((finding, index) => {
            const element = ensureIndicator(`rooticare-report-checker-specifics-indicator-${index}`, false);
            element.querySelector('.message').textContent = finding.reverse
                ? `Summary 未見對應 Specifics：${finding.note}`
                : `Specifics 未列入 Summary：${finding.note}`;
            element.style.display = 'flex';
            return { target: finding.target, element };
        });
        previousSpecificsIndicators.forEach(item => {
            if (!specificsIndicators.some(current => current.element === item.element)) item.element.remove();
        });

        // HR / Longest R-R 與全程 AF 的數值一致性：每筆不一致各一個提示，箭頭指向該 ECG。
        const previousHrIndicators = hrIndicators;
        hrIndicators = [
            ...getHeartRateMismatchFindings(report),
            ...getFullAFHeartRateFindings(report),
        ].map((finding, index) => {
            // 平均更慢 / 更快的提示附時間按鈕，可複製該 ECG 時間；報告值與自身 ECG 不符的提示不附。
            const withTimestamp = finding.timestamp !== undefined;
            const element = ensureIndicator(`rooticare-report-checker-hr-indicator-${index}`, withTimestamp);
            element.querySelector('.message').textContent = finding.message;
            if (withTimestamp) setTimestampButton(element, finding.timestamp);
            element.style.display = 'flex';
            return { target: finding.target, element };
        });
        previousHrIndicators.forEach(item => {
            if (!hrIndicators.some(current => current.element === item.element)) item.element.remove();
        });

        // Event Tags 間隔過近：每組各一個提示，附較晚 tag 的時間按鈕。
        const previousTagIndicators = tagIndicators;
        tagIndicators = getCloseEventTagFindings(report).map((finding, index) => {
            const element = ensureIndicator(`rooticare-report-checker-tag-indicator-${index}`, true);
            element.querySelector('.message').textContent = finding.message;
            setTimestampButton(element, finding.timestamp);
            element.style.display = 'flex';
            return { target: finding.target, element };
        });
        previousTagIndicators.forEach(item => {
            if (!tagIndicators.some(current => current.element === item.element)) item.element.remove();
        });

        const intervals = getDisplayedIntervals(report);
        const reportIntervalInfo = getReportIntervalInfo(report, intervals);
        const longestReported = reportIntervalInfo.seconds;
        // R-R 比較以毫秒進行；只有無實測基準時才將標題秒數乘 1000，避免顯示精度掩蓋差異。
        const baselineMs = reportIntervalInfo.milliseconds ?? longestReported * 1000;
        const longestInECG = intervals.reduce((best, item) =>
            item.milliseconds > (best?.milliseconds ?? baselineMs) ? item : best, null);

        // 僅提示比基準嚴格更大的間隔，且該間隔須位於 Longest R-R 來源之外。
        // 沒有可用基準或無較大值時不新增 R-R 提示，但仍更新其他提示的位置。
        if (!longestInECG ||
            longestInECG.milliseconds <= baselineMs ||
            reportIntervalInfo.sourceEcgs.includes(longestInECG.ecg)) {
            target = null;
            targetTimestamp = '';
            if (indicator) indicator.style.display = 'none';
            positionIndicator();
            return;
        }

        target = longestInECG.ecg;
        targetInterval = longestInECG.milliseconds / 1000;
        reportInterval = longestReported;
        targetTimestamp = extractTimestamp(longestInECG.title);
        indicator = ensureIndicator(CONFIG.indicatorId, true);
        indicator.querySelector('.message').textContent =
            `R-R ${targetInterval.toFixed(2)}s > 報告最長 ${reportInterval.toFixed(2)}s`;
        setTimestampButton(indicator, targetTimestamp);
        indicator.style.display = 'flex';
        positionIndicator();
    }

    // 每次內容變動重新計時，待 250 ms 沒有新的排程要求才掃描。
    // 合併 Angular / D3 連續更新，避免同一輪報告重畫期間反覆讀取半完成內容。
    function scheduleScan() {
        if (scanTimer) clearTimeout(scanTimer);
        scanTimer = setTimeout(scanReport, CONFIG.debounceMs);
    }

    // 安裝樣式並排程首次掃描，再監看內容、輸入、捲動與視窗尺寸變動。
    // DOM 監聽須排除提示自己的更新；否則掃描產生提示又觸發掃描，會形成重複更新。
    function init() {
        installStyle();
        scheduleScan();
        observer = new MutationObserver(records => {
            const indicatorIds = [CONFIG.indicatorId, CONFIG.maxSinusIndicatorId,
                ...vtIndicators.map(item => item.element.id)];
            const isIndicatorNode = node => {
                const element = node instanceof Element ? node : node?.parentElement;
                return Boolean(element && (
                    element.classList.contains('rooticare-report-checker-indicator') ||
                    element.closest('.rooticare-report-checker-indicator') ||
                    indicatorIds.includes(element.id)
                ));
            };
            // 忽略發生在提示內的變動，以及只新增 / 移除提示的批次；其他 DOM 更新才重新排程檢查。
            const hasReportChanges = records.some(record =>
                !isIndicatorNode(record.target) &&
                !(record.type === 'childList' && [...record.addedNodes, ...record.removedNodes]
                    .every(isIndicatorNode)));
            if (hasReportChanges) scheduleScan();
        });
        observer.observe(document.body, {
            childList: true,
            subtree: true,
            characterData: true,
            attributes: true,
            attributeFilter: ['class', 'style', 'x', 'y', 'width', 'height'],
        });
        // textarea.value 的改變不一定產生 DOM mutation，另監聽輸入事件以更新 Summary 比對。
        document.addEventListener('input', event => {
            if (event.target.matches?.('#af-print-dialog .diagnosis-textarea-blk textarea')) scheduleScan();
        });
        // 捲動只重排提示位置；視窗或可視區尺寸改變則重新掃描，處理報告重排後的目標。
        window.addEventListener('scroll', positionIndicator, true);
        window.addEventListener('resize', scheduleScan);
        window.visualViewport?.addEventListener('resize', scheduleScan);
    }

    // 等待 DOM 可用再初始化；腳本於 document-idle 載入時可直接開始。
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init, { once: true });
    } else {
        init();
    }
})();
