# JoySky 海外新客開發工作台

Cloudflare Worker + D1。

## 設定工作台密碼

密碼不可寫入程式碼、`README.md` 或 `wrangler.toml`。請以 Cloudflare secret 設定：

```bash
wrangler secret put WORKBENCH_PASSWORD
```

依提示輸入新密碼。部署後 Worker 會從環境變數讀取 `WORKBENCH_PASSWORD`。

本機開發可使用：

```bash
wrangler secret put WORKBENCH_PASSWORD --local
```

或在專案根目錄建立 `.dev.vars`（請勿提交到 git）：

```
WORKBENCH_PASSWORD=請換成你的密碼
JOYSKY_PAIRING_KEY=請換成 64 位十六進位配對金鑰
JOYSKY_SITE_ACCESS_TOKEN=請換成郵件 Worker 存取權杖
```

若未設定 `WORKBENCH_PASSWORD`，所有 `/api/` 請求都會被拒絕，並回傳明確錯誤。`/api/mail-worker` 不使用工作台密碼，改以 HMAC 配對金鑰與存取權杖驗證。

## 安全提醒

舊密碼曾出現在公開的 git 歷史中，即使已從目前檔案移除，仍應視為已外洩並立即輪替為新密碼。

## 寄信工作區

審核通過後，公司會出現在「寄信工作區」。開啟工作區時預設顯示「已有草稿」，並自動選取第一筆。若尚無草稿，系統會自動產生開發信草稿，但不會自動排隊或寄出。已存在的草稿不會被自動覆寫。使用者可修改後儲存，或按「重新產生草稿」。只有按下「確認寄出」且在對話框再次確認後，才會排入寄送佇列。若看過草稿後覺得不適合開發，可按「不適合，移除」；確認後公司會改為已排除並離開工作區，草稿仍保留。之後若在審核列表改回已通過，原本的草稿會再出現，不會重新產生。已排隊、寄送中、已寄出或結果不明的公司不能移除。

草稿依使用者提供的開發信規格產生：溫暖的供應商自我介紹、固定材料排列、影片介紹行、第二供應來源結語，以及完整公司署名。英文是實際寄出內容；中文全文只供 Grace 審核。工作區會做規格檢查，並標示不符項目。寄出時會把草稿正文轉成 HTML，內嵌產品卡片圖，並附上 `JoySky_Capabilities.pdf`。若這家公司已有排隊、寄送中、已寄出或結果不明的寄送紀錄，工作區改顯示該次 `mail_jobs` 實際內容，不再把目前的 HTML 範本套到舊信上。

若公司資料含武器等限制用語，會略過自動草稿並顯示原因。

既有尚未排隊或寄出的草稿，可在部署後改成新格式：

```bash
curl -X POST "https://joysky-workbench1.shihrx02.workers.dev/api/mail-workspace/migrate-format" \
  -H "X-Workbench-Key: $WORKBENCH_PASSWORD"
```

這支端點只補照片與照片句子，不改草稿其他文字。

正式 D1 若還沒有草稿資料表，工作台在第一次使用時會執行 `CREATE TABLE IF NOT EXISTS`。也可以手動執行：

```bash
npx wrangler d1 execute joysky-prospects --remote --file=./migrations/001_mail.sql
```

本機則把 `--remote` 拿掉，改用 `--local`。

## Workers AI

自動草稿使用 Workers AI 綁定 `AI`，模型為 `@cf/meta/llama-3.3-70b-instruct-fp8-fast`。若 AI 不可用或輸出未通過規格檢查，會改用固定範本。

請在 Cloudflare 帳戶啟用 Workers AI。本機 `wrangler dev` 呼叫 AI 也會打到正式帳戶並計費。每日有 10,000 Neurons 免費額度，超出後需 Workers Paid，並依模型費率計價。此 70B 模型約為每百萬 input tokens 26,668 Neurons、每百萬 output tokens 204,805 Neurons。一封草稿通常遠低於每日免費額度；若一次為大量已通過公司重產草稿，仍可能用完當日免費額度。

## 郵件 Worker 切換步驟

實際寄信的是另一個 Worker `joysky-confirmed-mail`。它每分鐘向工作台做已簽署的 `pairing_check` / `claim` / `report`，再以 HiNet SMTP 從 `hebe@joy-sky.com.tw` 寄出。沒有照片時仍是純文字；有照片時，更新後的郵件 Worker 會再呼叫 `attachment`，組成 `multipart/mixed`（UTF-8 純文字 + JPEG 附件）。

同帳戶的 workers.dev 對 workers.dev 請求會得到 404，因此已部署的郵件 Worker 改用 Cloudflare service binding：

- binding 名稱：`WORKBENCH`
- 目標服務：`joysky-workbench1`

`mail-worker/worker.js` 的 `scheduled()` 會優先使用 `env.WORKBENCH.fetch(request)`；若沒有這個 binding，才退回一般 `fetch`。SMTP 與安全邏輯不變。若設定了變數 `JOYSKY_PLATFORM`，仍可改寫目標網址，但正式環境應走 service binding。

切換後，舊審核站 `https://joysky-prospect-review.shihrx02.chatgpt.site` 不再是寄送來源。

建議順序：

1. 先合併並部署工作台，確認 `https://joysky-workbench1.shihrx02.workers.dev` 已包含 `/api/mail-worker`。
2. 在正式 D1 建立資料表：讓工作台自動建立，或執行 `migrations/001_mail.sql`。
3. 在工作台 Worker `joysky-workbench1` 設定與郵件 Worker 相同的 secrets：
   - `JOYSKY_PAIRING_KEY`：64 位十六進位配對金鑰
   - `JOYSKY_SITE_ACCESS_TOKEN`：郵件 Worker 呼叫工作台用的存取權杖
4. 確認工作台已綁定 Workers AI（`wrangler.toml` 的 `[ai] binding = "AI"`），且帳戶已啟用 Workers AI。
5. 確認郵件 Worker `joysky-confirmed-mail` 已有：
   - service binding `WORKBENCH` → `joysky-workbench1`
   - `JOYSKY_PAIRING_KEY`
   - `JOYSKY_SITE_ACCESS_TOKEN`
   - `JOYSKY_SMTP_PASSWORD`
   - `JOYSKY_RUN_MODE`（先維持 `pairing_check` 或 `verify`）
   - `JOYSKY_SEND_ENABLED`
6. 部署本 repo 的 `mail-worker/worker.js` 到 `joysky-confirmed-mail`。不要改 SMTP 或安全邏輯。工作台先上線時，舊郵件 Worker 會忽略 claim 裡多出來的 `attachment` 欄位，純文字信仍可寄出；但在新郵件 Worker 部署前，請先不要確認寄出已附照片的草稿，否則舊 Worker 只會寄出正文、不會附圖。
7. 先把郵件 Worker 設成 `JOYSKY_RUN_MODE=pairing_check`，確認日誌出現配對成功。
8. 再改回原本的寄送模式（`JOYSKY_RUN_MODE=send` 且 `JOYSKY_SEND_ENABLED=true`）。
9. 之後只在寄信工作區按「確認寄出」才會產生待寄工作。舊站上尚未完成的佇列不會自動搬過來。

工作台的 `wrangler.toml` 名稱仍是 `joysky-workbench`，正式站 Worker 名稱是 `joysky-workbench1`。部署工作台時請確認目標是正式站。
