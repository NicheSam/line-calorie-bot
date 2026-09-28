# LINE Calorie Bot

> 互動與餐次升級：支援同餐分張上傳、自然對話、修改預覽、版本驗證與操作復原。維持 Apps Script＋LINE，沿用 Sheets、Drive 與 Gemini，不需要 Cloudflare。新版入口驗證碼及補處理排程請見 [升級與部署說明](docs/UPGRADE.md)。

個人用 LINE 熱量與身體紀錄 Bot。使用 Google Apps Script 作為 webhook，LINE 作為互動入口，Google Sheets 作為資料庫，Google Drive 保存圖片與長期記憶，Gemini 負責圖片判讀、自然語言理解與趨勢建議。

這個專案的重點不是做一個通用商業產品，而是整理一套「用 Codex 協作，自己部署、自己測試、自己迭代 UX」的個人健康追蹤工具。

## 建議閱讀路線

如果你只是想先了解這個 Bot 能做什麼，先看本 README。

如果你想自己部署，建議照這個順序讀：

1. [用 Codex 協作部署 LINE 熱量追蹤 Bot](docs/LINE_BOT_Codex_協作部署教學.md)
   - 從設定目標、建立帳號、貼 Apps Script、部署 webhook、除錯到 UX 迭代的完整流程。
2. [部署檢查表](docs/DEPLOY_CHECKLIST.md)
   - 部署時逐項確認 LINE、Apps Script、Google Sheets、Drive、Gemini、Rich Menu 是否完成。
3. [Script Properties 範例](examples/script-properties.example.md)
   - Apps Script 需要設定哪些環境值，以及哪些值不能提交到 GitHub。

這個 repo 不只是一包程式碼，也包含一份「如何跟 Codex 協作把個人 LINE Bot 做出來」的部署教學。

## 目前體驗

使用者主要透過 LINE Rich Menu 操作：

```text
今日紀錄｜常用餐點｜記錄飲食
本週回顧｜身體數據｜AI教練
```

也可以直接傳照片或輸入文字指令。

### 飲食紀錄

- 傳餐點照片：Gemini 估算熱量、蛋白質、碳水、脂肪。
- 傳營養標示照片：保留可讀數字，缺漏營養素可合理補估並標註。
- 合菜照片預設估算一人份；常吃的餐點可存成常用餐點，之後直接選取記錄。
- 飲食日以凌晨 04:00 分界；日報、週報支援 LINE 推送，修改歷史紀錄後更新相關報告。
- 記錄成功後回覆 Flex 卡片，顯示本餐營養、今日進度與短提醒。
- 會先判斷照片份量情境，例如一口、單顆、試吃、小碗、小紙盤、一般一人份或多人份。
- 對少量試吃、幾塊肉、局部特寫、單顆點心等情境，會避免直接套用完整主餐或完整一份的熱量。
- 支援快速刪除上一筆：`不記錄`、`這筆不算`。
- 支援復原上一動作：`復原`、`undo`。

### 自然語言修正

可以用較口語的方式修正上一筆餐點：

```text
改700
改700 P30
改700 P30 C60
這餐應該 700 左右，蛋白質大概 30
碳水抓 60，脂肪不要動
```

明確且能定位紀錄的修正會直接處理，完成後可以復原；刪除、合併等操作整批預覽確認，不逐筆反覆追問。也能說「把昨天晚餐移到今天」或直接詢問飲食問題；有歧義時才釐清。

### 常用餐點

從餐點卡片按「設為常用」，保存店家、名稱、標準份量與營養資訊。之後從「常用餐點」選取，調整份量再記錄，不必重拍照片。每筆飲食保留當時的營養快照，修改常用設定不會回頭改掉歷史紀錄。

### 合菜、分張上傳與營養補估

- 同飲食日距餐次第一筆預設 90 分鐘內的食品自動歸同餐，餐數與食物筆數分開顯示。可用「改成另一餐」修正分組。
- 一桌合菜估算一人會取用的份量，不直接記整桌，也不固定除以四；已明確說明一人吃完整份時不縮小。
- 只有熱量、蛋白質等部分數字時，可補估其餘營養素，保留已知值並註明補估。
- 營養總計、網站或其他 AI 的營養文字截圖也可讀取；明確為全天總計或僅供討論的內容不重複入帳。
- 同一食品補標示，請從原卡片「更多操作」選「補標示」，避免另算一份。
- 標示依可讀的每包、每份或每 100g 基準記錄，目前不主動詢問吃了幾份；實際份量不同可自行修正。

### 今日狀態

輸入 `今日` 或點 Rich Menu 的「今日紀錄」：

- 顯示今日熱量 / 目標熱量
- 顯示剩餘或超出熱量
- 顯示蛋白質 / 目標蛋白質
- 顯示碳水、脂肪與餐數

### 本週總結

手動輸入 `本週總結` 或點 Rich Menu 的「本週回顧」時，會回覆一張即時 Flex 卡片：

- 本週日期區間
- 紀錄餐數 / 紀錄天數
- 平均熱量
- 平均蛋白質
- 修正筆數 / 低信心筆數
- 最多 3 條下週重點建議

這個功能是即時查詢，不會建立 Markdown，不會寫入 Drive，也不會寫入 MemoryIndex。

### 凌晨四點結算與自動報告

飲食日為當天 04:00 至隔日 04:00。例如週二凌晨 01:00 的新紀錄歸入週一。日報在隔日 04:00 後結算，週報在週一 04:00 後回顧前一週；皆保存 Markdown 到 Drive 並推送 LINE。

- 日報先給當日重點與下一餐可做的一項調整。
- 週報先給結論、進食模式與可能原因，再提出最多兩項下週行動，數字放在摘要與完整報告中。
- 週報直接讀餐點、時間、使用者補充情境及身體數據，不只整理日報文字。未確認的地點、活動保持推測，不把食物名稱當成精確微量營養數字。
- 必要時每輪問 1–3 個關鍵問題、最多兩輪；回答後更新判斷，不要求所有問題都回答。
- 修改歷史紀錄後重算相關日期，並排程更新已存在的日報與週報。

排程每 5 分鐘檢查，不保證整點送達；無紀錄的期間不推送，沒記錄也不等於零攝取。上傳時間不直接等同實際進食時間。手動「本週總結」仍是獨立的即時查詢。

### 模型與用量

圖片通常一次 AI 請求完成分類、讀取與估算，缺漏時最多補讀一次。今日統計、確認及復原等固定操作不需 AI；報告資料未改變時可讀快取。

`GEMINI_MODEL` 設定共用模型，也可分別指定 `GEMINI_CHAT_MODEL`、`GEMINI_VISION_MODEL`、`GEMINI_COACH_MODEL`、`GEMINI_REPORT_MODEL`。換模型時須同步設定 `GEMINI_MODEL_PRICES_JSON`。

`ApiUsage` 記錄輸入、輸出、思考 token、重試與估算成本。程式預設值見 [Config.gs](apps-script/Config.gs)，不代表已部署專案的實際設定；月預算是應用層估算門檻，不是供應商帳單硬上限。

### AI 教練

點 `AI教練` 時，會根據今日紀錄呼叫 Gemini，產生短建議。Gemini 忙碌或失敗時，會退回本地規則建議，不會讓按鈕整個壞掉。

### 身體紀錄

- 傳體重機 / InBody 照片：Gemini OCR 讀取身體數據。
- 文字輸入：`體重 75.3 體脂 18.3 骨骼肌 32.1`
- 記錄到 `BodyMetrics`，供每日 / 每週記憶參考。

### FoodRules 與校正

- `FoodRules` 保存常見食物的基準營養值。
- `NutritionGuardrails` 防止明顯不合理估算，例如蛋白質過低、茶葉蛋數值失真、甜點被錯誤套用主餐規則。
- 針對少量 / 試吃 / 小份量照片，系統會跳過主餐型下限，避免把小碗雞腿肉、單顆水餃或少量炸物放大成完整一餐。
- Gemini 會輸出份量等級與用餐情境，讓後處理規則知道這是 `tiny`、`small`、`normal`、`large` 或 `unknown`。
- `修正學習` 可整理近期使用者修正，產生 FoodRules 建議草案。

### 估算限制

餐點照片估算仍然是粗估，不是精密營養秤。以下情境容易出錯：

- 照片缺乏比例尺，無法判斷實際重量。
- 醬料、油量、裹粉厚度、滷汁含糖量看不出來。
- 餐會試吃、分食、只拍局部、只剩幾口。
- 同一食物在不同店家差異很大，例如便當、滷味、早餐店、炸物。

這個 Bot 的策略是先保守估算，允許使用者用自然語言修正，再把修正累積成後續 FoodRules 與個人化建議。

## Repo 結構

新版主要模組：`WebhookService.gs` 負責排隊與去重，`ImageService.gs` 負責圖片與補估，`ConversationService.gs`／`RecordService.gs` 負責對話與資料修改，`FavoriteService.gs` 負責常用餐點，`ReportService.gs`／`ReviewService.gs` 負責報告與補充回答，`AiService.gs` 負責模型計量。

下列為基礎目錄；`tests/` 包含模擬測試，`.github/workflows/` 執行 CI，`tools/` 保存選單與驗證工具。

```text
line-calorie-bot/
├─ apps-script/
│  ├─ Code.gs
│  ├─ Config.gs
│  ├─ Utils.gs
│  ├─ CommandRouter.gs
│  ├─ LineService.gs
│  ├─ GeminiService.gs
│  ├─ SheetService.gs
│  ├─ DriveService.gs
│  ├─ MemoryService.gs
│  ├─ FlexMessageService.gs
│  ├─ RichMenuService.gs
│  ├─ FoodRulesSeed.gs
│  ├─ NutritionGuardrails.gs
│  └─ ChineseViewService.gs
├─ assets/
│  └─ rich-menu-v1-2500x1686-q90.jpg
├─ docs/
│  ├─ DEPLOY_CHECKLIST.md
│  └─ LINE_BOT_Codex_協作部署教學.md
├─ examples/
│  └─ script-properties.example.md
└─ README.md
```

## Google Sheets

主要資料表：

- `MealLogs`：飲食紀錄。
- `BodyMetrics`：體重機 / InBody / 身體數據。
- `FoodRules`：食物基準資料。
- `WebhookDebug`：webhook debug。
- `UserProfile`：個人目標設定。
- `SystemEvents`：系統事件與錯誤。
- `ApiUsage`：Gemini API 使用量與估算成本。
- `MemoryIndex`：長期記憶索引。
- `DailySummary`：每日彙總。
- `PendingActions`：異常修正等待確認。
- `UndoActions`：復原上一動作。
- `FavoriteMeals`／`FavoriteTickets`：常用餐點與操作狀態。
- `ConversationState`：最近對話與目前操作。
- `WebhookInbox`／`ProcessedEvents`：收件、去重與處理狀態。
- `ReviewQuestions`／`ReportRefresh`：日報補充問題與報告更新佇列。

中文閱讀分頁：

- `飲食紀錄_中文`
- `身體紀錄_中文`
- `API使用紀錄_中文`
- `每日總結_中文`
- `欄位說明`

## 部署流程

1. 建立 LINE Official Account 與 Messaging API Channel。
2. 建立 Google Sheet。
3. 建立 Google Drive 主資料夾。
4. 取得 Gemini API key。
5. 建立 Google Apps Script 專案。
6. 將 `apps-script/` 內所有 `.gs` 與 `appsscript.json` 同步至 Apps Script，時區使用 `Asia/Taipei`。
7. 設定 Script Properties，參考 [examples/script-properties.example.md](examples/script-properties.example.md)。
8. 執行初始化函式：

```text
setupSheets()
setupChineseViews()
setupWebhookInboxTrigger()
setupDailyMemoryTrigger()
setupFavoriteRichMenu()
```

9. 部署 Apps Script Web App。
10. 將 Web App 版本部署的 `/exec` URL 存入 Script Property `DIRECT_WEB_APP_URL`，執行 `activateDirectWebhook()` 設定附入口驗證碼的 LINE Webhook。
11. 執行 `verifyDirectWebhookDeployment()`，並在 LINE Developers 確認 webhook 啟用與重送設定。
12. 用 LINE 實測。

`setupDailyMemoryTrigger()` 統一管理日報與週報；`setupWeeklyMemoryTrigger()` 保留相容用途，無須重複執行。更新既有專案請先閱讀 [升級與部署說明](docs/UPGRADE.md)，原部署教學部分內容屬較早版本。

**入口驗證碼不是 LINE 官方簽章驗證。** Apps Script 無法讀取 `x-line-signature`，目前使用私密網址驗證碼；完整 webhook 網址應視為秘密，不可公開。此方案不需要 Cloudflare。

## Rich Menu

目前選單使用 `assets/main-menu.png`；執行 `setupFavoriteRichMenu()` 會安裝內建圖像及對應六格操作，不需另外上傳 Drive。

![目前六格選單](assets/main-menu.png)

以下舊版圖像及安裝方式仍保留供相容使用：

```text
assets/rich-menu-v1-2500x1686-q90.jpg
```

設定方式：

1. 將 JPG 上傳到 Google Drive。
2. 複製 Drive file ID。
3. 在 Apps Script Script Properties 設定：

```text
RICH_MENU_IMAGE_FILE_ID=你的圖片 file ID
```

4. 執行：

```text
setupLineRichMenu()
```

注意：LINE Rich Menu 圖片大小限制為 1 MB，所以使用 JPG，不使用原始 PNG。

## Script Properties

必要值請參考 [examples/script-properties.example.md](examples/script-properties.example.md)。

不要把真實值提交到 Git：

- `LINE_CHANNEL_SECRET`
- `LINE_CHANNEL_ACCESS_TOKEN`
- `GEMINI_API_KEY`
- `SHEET_ID`
- `DRIVE_ROOT_FOLDER_ID`
- `RICH_MENU_IMAGE_FILE_ID`

## 部署後測試

本機需要 Node.js 22，執行：

```bash
npm run check
npm test
```

目前公開版有 109 項模擬測試，涵蓋去重、餐次、跨日修改、常用餐點、報告與營養補估；不代表真實照片辨識準確率。部署後另測合菜一人份、同餐分張上傳、部分營養標示、常用餐點與日報補充回答。

建議依序測：

```text
今日
記飲食
記體重
API額度
AI教練
本週總結
```

再測實際資料流程：

```text
傳餐點照片
傳小份量照片，例如小碗幾塊肉、單顆水餃、試吃點心
改700 P30
不記錄
復原
傳營養標示照片
體重 75.3 體脂 18.3 骨骼肌 32.1
```

## Git 與資料安全

`.gitignore` 已排除常見敏感與個人資料：

- `.env`
- `secrets/`
- `exports/`
- `data/`
- `photos/`
- `memory_md/`
- `*.xlsx`
- `*.csv`

請不要提交：

- API key
- LINE token
- Google Sheet 匯出資料
- 餐點照片
- 體重機 / InBody 照片
- 自動產生的記憶 Markdown

## Codex 協作方式

這個專案是以 Codex 協作方式逐步完成：

1. 先釐清使用者流程與系統流程。
2. 使用者建立 LINE / Google / Gemini 帳號與權限。
3. Codex 產生 Apps Script。
4. 使用者貼上 Apps Script 並實測。
5. 把錯誤截圖、LINE 回覆、Google Sheet 狀態交給 Codex 分析。
6. 依真實 UX 逐步改善功能。
7. 將穩定版本提交到 GitHub。

## 授權

尚未指定授權。公開或讓他人使用前，請自行決定是否加入 MIT、Apache-2.0 或保留所有權利。
