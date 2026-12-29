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

## 開發信草稿與寄送

詳情頁可以選擇聯絡窗口、撰寫主旨與英文正文（中文備註選填），並儲存草稿。只有按下「確認寄出」且在對話框再次確認後，才會排入寄送佇列。系統不會自動排隊或自動寄信。同一份草稿若已在排隊、領取中、已寄出或結果不明，不能再重複寄送。

正式 D1 目前還沒有 `drafts`、`mail_jobs`、`mail_nonces` 資料表。工作台在第一次使用草稿或郵件 RPC 時會執行 `CREATE TABLE IF NOT EXISTS`。也可以手動執行：

```bash
npx wrangler d1 execute joysky-prospects --remote --file=./migrations/001_mail.sql
```

本機則把 `--remote` 拿掉，改用 `--local`。

## 郵件 Worker 切換步驟

目前實際寄信的是另一個 Worker `joysky-confirmed-mail`。它每分鐘向舊審核站 `https://joysky-prospect-review.shihrx02.chatgpt.site` 做已簽署的 `pairing_check` / `claim` / `report`，再以 HiNet SMTP 從 `hebe@joy-sky.com.tw` 寄出純文字信。這個 repo 內的 `mail-worker/worker.js` 是修改後副本，SMTP 與安全邏輯不變，只把對象改成工作台 `https://joysky-workbench1.shihrx02.workers.dev`。若設定了變數 `JOYSKY_PLATFORM`，會改用該網址。

切換後，舊審核站不再是寄送來源。請在使用者同意後再部署郵件 Worker。

建議順序：

1. 先合併並部署工作台，確認 `https://joysky-workbench1.shihrx02.workers.dev` 已包含 `/api/mail-worker`。
2. 在正式 D1 建立資料表：讓工作台自動建立，或執行上面的 `migrations/001_mail.sql`。
3. 在工作台 Worker `joysky-workbench1` 設定與郵件 Worker 相同的 secrets：
   - `JOYSKY_PAIRING_KEY`：64 位十六進位配對金鑰
   - `JOYSKY_SITE_ACCESS_TOKEN`：郵件 Worker 呼叫工作台用的存取權杖
4. 確認郵件 Worker `joysky-confirmed-mail` 已有：
   - `JOYSKY_PAIRING_KEY`
   - `JOYSKY_SITE_ACCESS_TOKEN`
   - `JOYSKY_SMTP_PASSWORD`
   - `JOYSKY_RUN_MODE`（先維持 `pairing_check` 或 `verify`）
   - `JOYSKY_SEND_ENABLED`
5. 部署本 repo 的 `mail-worker/worker.js` 到 `joysky-confirmed-mail`。不要改 SMTP 或安全邏輯。
6. 先把郵件 Worker 設成 `JOYSKY_RUN_MODE=pairing_check`，確認日誌出現配對成功。
7. 再改回原本的寄送模式（`JOYSKY_RUN_MODE=send` 且 `JOYSKY_SEND_ENABLED=true`）。
8. 之後只在工作台按「確認寄出」才會產生待寄工作。舊站上尚未完成的佇列不會自動搬過來。

工作台的 `wrangler.toml` 名稱仍是 `joysky-workbench`，正式站 Worker 名稱是 `joysky-workbench1`。部署工作台時請確認目標是正式站。
