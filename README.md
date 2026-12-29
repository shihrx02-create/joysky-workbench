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
```

若未設定 `WORKBENCH_PASSWORD`，所有 `/api/` 請求都會被拒絕，並回傳明確錯誤。

## 安全提醒

舊密碼曾出現在公開的 git 歷史中，即使已從目前檔案移除，仍應視為已外洩並立即輪替為新密碼。
