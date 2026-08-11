import "dotenv/config";
import express from "express";
import cors from "cors";
import { InferenceClient } from "@huggingface/inference";
import { retrieveInvestments, getAllInvestments } from "./rag.js";

const app = express();
const PORT = process.env.PORT || 5000;
const MODEL = process.env.HF_MODEL || "openai/gpt-oss-120b:fastest";

if (!process.env.HF_TOKEN) {
  console.warn("WARNING: HF_TOKEN is missing. Add it to backend/.env");
}

const hf = new InferenceClient(process.env.HF_TOKEN);

app.use(cors({
  origin: [
    "https://nlp-project-lake.vercel.app",
    "http://localhost:5173",
    "http://localhost:3000"
  ]
}));
app.use(express.json());

const SYSTEM_PROMPT = `
You are a knowledgeable and general financial and investment assistant.

You can:
- Explain general investment concepts, strategies, and financial terminology.
- Explain different asset classes (stocks, real estate, crypto, bonds, index funds, etc.).
- Provide general educational guidance on risk management, diversification, and portfolio building.
- Compare general investment strategies and asset types.

You must NOT:
- Provide personalized financial advice or tell the user explicitly what to buy/sell.
- Guarantee investment returns.
- Claim to have real-time market prices or live ticker data.
- Invent fake real-time market data.

When specific local investment data is provided in the prompt context, use it to enhance your answer. If no local context is provided, answer using your general knowledge about investments. Always respond in the language used by the user.`;

function buildContext(items) {
  if (!items || items.length === 0) return "";
  
  return items.map(item => `
Investment Option:
- Name: ${item.name}
- Type: ${item.type}
- Sector: ${item.sector}
- Minimum investment: SAR ${item.minimumInvestment}
- Expected return: ${item.expectedReturn}%
- Risk: ${item.risk}
- Duration: ${item.duration}
- Description: ${item.description}
`).join("\n");
}

function confidenceFromRetrieval(topScore, itemCount) {
  if (!itemCount || topScore <= 0) return 70; // نسبة ثقة افتراضية للإجابات العامة

  const value = Math.round(Math.min(96, 55 + topScore * 20));
  return Math.max(55, value);
}

app.get("/api/health", (req, res) => {
  res.json({ ok: true, model: MODEL });
});

app.get("/api/investments", (req, res) => {
  res.json(getAllInvestments());
});

app.post("/api/chat", async (req, res) => {
  try {
    const { message, history = [] } = req.body;

    if (!message || typeof message !== "string" || !message.trim()) {
      return res.status(400).json({ error: "Message is required." });
    }

    if (!process.env.HF_TOKEN) {
      return res.status(500).json({
        error: "HF_TOKEN is missing. Add your Hugging Face token to backend/.env."
      });
    }

    // 2️⃣ استرجاع البيانات المتاحة (اختياري)
    let items = [];
    let topScore = 0;
    try {
      const retrievalResult = retrieveInvestments(message.trim());
      items = retrievalResult.items || [];
      topScore = retrievalResult.topScore || 0;
    } catch (e) {
      console.warn("RAG Retrieval skipped or failed:", e.message);
    }

    const context = buildContext(items);

    const safeHistory = Array.isArray(history)
      ? history
          .filter(m => m && (m.role === "user" || m.role === "assistant") && typeof m.content === "string")
          .slice(-6)
          .map(m => ({ role: m.role, content: m.content }))
      : [];

    // 3️⃣ بناء نص الـ User Prompt بشكل هجين (General + RAG Context)
    const userPromptText = context 
      ? `ADDITIONAL SPECIFIC DATA AVAILABLE:\n${context}\n\nUSER QUESTION:\n${message.trim()}\n\nInstructions: Answer the user's question. Use the additional data above if relevant, otherwise rely on your general knowledge.`
      : message.trim();

    const response = await hf.chatCompletion({
      model: MODEL,
      messages: [
        { role: "system", content: SYSTEM_PROMPT },
        ...safeHistory,
        {
          role: "user",
          content: userPromptText
        }
      ],
      max_tokens: 600, // زيادة عدد الكلمات لإعطاء إجابات عامة وشاملة
      temperature: 0.4  // زيادة طفيفة في الحرارة لإعطاء مرونة في الشرح والتوضيح
    });

    const answer =
      response?.choices?.[0]?.message?.content?.trim() ||
      "عذراً، لم أستطع معالجة الإجابة في الوقت الحالي.";

    res.json({
      answer,
      confidence: confidenceFromRetrieval(topScore, items.length),
      sources: items.map(item => ({
        id: item.id,
        name: item.name
      }))
    });
  } catch (error) {
    console.error("Chat error:", error);

    res.status(500).json({
      error: "The chatbot could not generate a response.",
      details: process.env.NODE_ENV === "development" ? error.message : undefined
    });
  }
});

app.listen(PORT, () => {
  console.log(`Backend running at http://localhost:${PORT}`);
  console.log(`Using Hugging Face model: ${MODEL}`);
});