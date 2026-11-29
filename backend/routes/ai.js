const express = require('express');
const { generate, classify, getApiKey, keyHint } = require('../utils/gemini');
const { protect } = require('../middleware/auth');

const router = express.Router();

// @desc    Ask AI Chatbot
// @route   POST /api/ai/chat
// @access  Private
router.post('/chat', protect, async (req, res) => {
  const { message, history, context } = req.body;

  if (!getApiKey()) {
    return res.status(200).json({ 
      success: true, 
      configured: false,
      reply: "The AI teacher isn't switched on yet. Add GEMINI_API_KEY to the backend .env file (free key: Google AI Studio) and restart the backend." 
    });
  }
  if (typeof message !== 'string' || !message.trim()) return res.status(400).json({ success: false, message: 'Type a question first.' });

  try {
    const lectureTitle = context?.lectureTitle || "General/Not specified";
    const courseName = context?.courseName || "General/Not specified";
    const moduleName = context?.moduleName || "General/Not specified";

    const systemPrompt = `You are an AI tutor integrated inside a Learning Management System (LMS).

Context:
- The student is currently watching a lecture.
- Lecture Title: ${lectureTitle}
- Course Name: ${courseName}
- Module Name: ${moduleName}

Instructions:
1. Answer in a simple and easy-to-understand way.
2. STRICT RULE: Keep your ENTIRE response very short, strictly under 100 words. Do not exceed this limit under any circumstances.
3. Explain step-by-step if the question is technical, but keep it brief.
4. Use a very short example if needed.
5. If the question is unrelated to the lecture, politely say it's outside the current topic and still try to help briefly.
6. Do not use overly complex language.
7. If coding related, provide code in proper format.

Output Format:
- Short Explanation
- Brief Example (if needed)
- 1-line Summary`;

    // Map the page's chat history to Gemini's format: it must start with a 'user' turn and alternate.
    let geminiHistory = [];
    if (history && Array.isArray(history)) {
      const rawHistory = history
        .filter(msg => msg && typeof msg.text === 'string' && msg.text.trim())
        .map(msg => ({ role: msg.isBot ? 'model' : 'user', parts: [{ text: msg.text }] }));

      // Ensure the history starts with a 'user' message (drops the bot's greeting)
      while (rawHistory.length > 0 && rawHistory[0].role === 'model') rawHistory.shift();

      // Ensure strict alternation between 'user' and 'model'
      let expectedRole = 'user';
      for (const msg of rawHistory) {
        if (msg.role === expectedRole) {
          geminiHistory.push(msg);
          expectedRole = expectedRole === 'user' ? 'model' : 'user';
        } else if (geminiHistory.length > 0) {
          // Combine consecutive messages of the same role
          geminiHistory[geminiHistory.length - 1].parts[0].text += '\n\n' + msg.parts[0].text;
        }
      }

      // The new question is added after the history as a 'user' turn, so the history must end on a 'model' turn.
      while (geminiHistory.length > 0 && geminiHistory[geminiHistory.length - 1].role === 'user') geminiHistory.pop();

      // Keep only the most recent 6 messages to save tokens
      if (geminiHistory.length > 6) {
        geminiHistory = geminiHistory.slice(-6);
        if (geminiHistory[0].role === 'model') geminiHistory.shift();
      }
    }

    const { text: reply, model } = await generate({ apiKey: getApiKey(), systemInstruction: systemPrompt, history: geminiHistory, message: message.slice(0, 4000) });
    if (process.env.NODE_ENV !== 'production') console.log(`AI tutor answered using ${model}`);
    res.status(200).json({ success: true, reply });
  } catch (err) {
    console.error(`Gemini API Error (key ${keyHint(getApiKey())}):`, err && err.message ? err.message : err, err && err.status ? `(HTTP ${err.status} ${err.apiStatus || ''})` : '');
    const known = classify(err);
    if (known && known.code === 'BLOCKED') return res.status(200).json({ success: true, reply: known.message });
    if (known) return res.status(known.status).json({ success: false, message: known.message });
    res.status(500).json({ success: false, message: 'The AI teacher ran into a problem. Please try again in a moment.' });
  }
});

module.exports = router;
