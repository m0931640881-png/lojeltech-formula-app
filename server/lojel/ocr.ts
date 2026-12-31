import type { Express, Request, Response } from "express";
import rateLimit from "express-rate-limit";

const schemaPrompt = `辨識這張繁體中文工廠配方單，僅回傳 JSON 物件，欄位為 type_code, created_date, customer, fabric, thickness, width, color, incoming_yards, default_yard_per_hand, basis_hands, zone1_materials, zone2_pigments。日期可為民國年，照原文回傳；基準手數只允許 0.5 或 1。zone1_materials 與 zone2_pigments 為陣列，每筆包含 name、quantity、unit（KG 或 g）。看不清的欄位回傳空字串或 null，不可猜測。`;

function getKey(req?: Request): string | undefined {
  const header = req?.get("x-lojel-ocr-api-key")?.trim();
  const value = header || process.env.LOJEL_OCR_API_KEY?.trim();
  return value || undefined;
}

function decodeJsonContent(text: string): unknown {
  const clean = text.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  return JSON.parse(clean) as unknown;
}

export function registerLojelOcrRoutes(app: Express): void {
  const limiter = rateLimit({ windowMs: 60_000, limit: 10, standardHeaders: true, legacyHeaders: false });
  app.get("/api/lojel/ocr/status", (req: Request, res: Response) => {
    const provider = process.env.LOJEL_OCR_PROVIDER === "gemini" ? "gemini" : "openai-compatible";
    res.json({ configured: Boolean(getKey(req)), provider, model: process.env.LOJEL_OCR_MODEL || (provider === "gemini" ? "gemini-2.5-flash" : "gpt-4o-mini") });
  });

  app.post("/api/lojel/ocr/parse", limiter, async (req: Request, res: Response) => {
    const key = getKey(req);
    if (!key) {
      res.status(503).json({ error: "OCR_API_KEY_MISSING", message: "請在系統設定輸入 OCR API Key，或在伺服器安全設定中配置 LOJEL_OCR_API_KEY。" });
      return;
    }
    const { imageBase64, mimeType } = req.body as { imageBase64?: string; mimeType?: string };
    if (typeof imageBase64 !== "string" || imageBase64.length > 8_000_000 || !["image/jpeg", "image/png"].includes(mimeType ?? "")) {
      res.status(400).json({ error: "INVALID_IMAGE", message: "請提供壓縮後的 JPEG 或 PNG 圖片。" });
      return;
    }

    const provider = process.env.LOJEL_OCR_PROVIDER === "gemini" ? "gemini" : "openai-compatible";
    const model = process.env.LOJEL_OCR_MODEL || (provider === "gemini" ? "gemini-2.5-flash" : "gpt-4o-mini");
    const base64 = imageBase64.replace(/^data:image\/(?:jpeg|png);base64,/, "");
    try {
      let response: globalThis.Response;
      if (provider === "gemini") {
        const baseUrl = (process.env.LOJEL_OCR_BASE_URL || "https://generativelanguage.googleapis.com/v1beta").replace(/\/$/, "");
        response = await fetch(`${baseUrl}/models/${encodeURIComponent(model)}:generateContent`, {
          method: "POST",
          headers: { "Content-Type": "application/json", "x-goog-api-key": key },
          body: JSON.stringify({ contents: [{ parts: [{ text: schemaPrompt }, { inline_data: { mime_type: mimeType, data: base64 } }] }], generationConfig: { responseMimeType: "application/json" } }),
        });
      } else {
        const baseUrl = (process.env.LOJEL_OCR_BASE_URL || "https://api.openai.com/v1").replace(/\/$/, "");
        response = await fetch(`${baseUrl}/chat/completions`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
          body: JSON.stringify({ model, response_format: { type: "json_object" }, messages: [{ role: "user", content: [{ type: "text", text: schemaPrompt }, { type: "image_url", image_url: { url: `data:${mimeType};base64,${base64}`, detail: "high" } }] }] }),
        });
      }
      if (!response.ok) {
        console.warn("[lojel-ocr] provider returned status", response.status);
        res.status(502).json({ error: "OCR_PROVIDER_ERROR", message: "辨識服務目前無法完成，請稍後重試或手動填寫。" });
        return;
      }
      const payload = (await response.json()) as Record<string, unknown>;
      const text = provider === "gemini"
        ? (((payload.candidates as Array<{ content?: { parts?: Array<{ text?: string }> } }> | undefined)?.[0]?.content?.parts?.[0]?.text) ?? "")
        : (((payload.choices as Array<{ message?: { content?: string } }> | undefined)?.[0]?.message?.content) ?? "");
      if (!text) throw new Error("OCR service returned no JSON text");
      res.json({ data: decodeJsonContent(text) });
    } catch (error) {
      console.error("[lojel-ocr] request failed", error instanceof Error ? error.message : "unknown error");
      res.status(502).json({ error: "OCR_PARSE_FAILED", message: "辨識結果無法解析成 JSON，請人工輸入或重試。" });
    }
  });
}
