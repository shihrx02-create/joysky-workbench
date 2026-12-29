# JoySky 加工成品照片庫

來源：公司官網 [https://www.joy-sky.com.tw](https://www.joy-sky.com.tw) 的產品分類圖與成品相簿。只收久翔自己的加工零件照片。

未收入：

- logo、banner、SEO 圖
- 證書與廠房環境照
- 人物、輪椅、汽車、遊戲手把、砂輪火花等應用情境圖
- 客戶產品圖

共 **32** 張。檔案放在 `public/work-photos/`，以 Workers static assets 提供，路徑為 `/work-photos/<id>.jpg`。長邊不超過 1200px，每張都小於 300 KB。不需要另建 R2 bucket。

每張照片的製程、材料、零件類型、可見特徵與來源網址寫在 `src/work-photos.js`。

選圖規則：

1. 用產品名稱、零件名稱、切入點、適合理由、確認材料與舊紀錄做關鍵字評分。
2. 分數夠高時選最相關的久翔照片。
3. 沒有相近特徵時，改選一般代表性的不鏽鋼車削組合照。
4. 草稿可改選或移除照片。只有實際附上照片時，英文與中文才寫照片句子。

既有草稿補圖：

```bash
curl -X POST "$WORKBENCH_URL/api/mail-workspace/backfill-photos" \
  -H "X-Workbench-Key: $WORKBENCH_PASSWORD"
```

這支端點只替還沒有照片的已通過草稿選圖，並在英文、中文正文補上照片句子，不改其他文字。
