const { GoogleGenerativeAI } = require('@google/generative-ai');

// Initialize Gemini
const genAI = new GoogleGenerativeAI(process.env.GEMINI_API_KEY);

const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));

/**
 * Generate a pool of questions for a test given the subject, syllabus, and the totalQuestions parameter.
 * To ensure enough questions for the adaptive logic, we'll generate sufficient questions for each difficulty level.
 */
async function generateQuestionPool(subject, syllabus, totalQuestions) {
  let attempts = 0;
  const maxRetries = 3;

  while (attempts < maxRetries) {
    try {
      const model = genAI.getGenerativeModel({ model: "gemini-2.5-flash", generationConfig: { responseMimeType: "application/json" } });

      // Determine how many questions per difficulty we should generate.
      // If the test limit is N questions, in worst/best cases they might consume N questions of a single difficulty.
      // Generating N questions per difficulty is safe.
      const questionsPerDifficulty = totalQuestions;

      const prompt = `
You are an expert ${subject} teacher. Generate a bank of exactly ${questionsPerDifficulty} questions for EACH of the 3 difficulty levels: EASY, MEDIUM, HARD based on the following syllabus: "${syllabus}".
In total, you must return ${questionsPerDifficulty * 4} questions.

For each question, ensure you assign a specific "subTopic" tag from the syllabus (e.g. "Linear Equations") so we can track the student's weak topics.

Also, return exactly 4 options per question, and define the correctAnswer as the exact string of the correct option.

Return the result purely as a JSON array (no markdown wrap) with this exact schema:
[
  {
    "text": "The question text",
    "options": ["Option A", "Option B", "Option C", "Option D"],
    "correctAnswer": "Option A (this must exactly match one of the options)",
    "difficulty": "EASY|MEDIUM|HARD",
    "subTopic": "Specific Topic Name"
  }
]
`;

      const result = await model.generateContent(prompt);
      const responseText = result.response.text();

      // Parse the JSON array
      let parsedData = [];
      try {
        parsedData = JSON.parse(responseText);
      } catch (e) {
        // Strip out any accidental markdown blocks that Gemini might have attached
        const cleanJsonStr = responseText.replace(/```json/g, '').replace(/```/g, '').trim();
        parsedData = JSON.parse(cleanJsonStr);
      }

      return parsedData;
    } catch (error) {
      attempts++;
      console.error(`Gemini Error (Attempt ${attempts}/${maxRetries}):`, error);

      if (attempts >= maxRetries) {
        throw new Error('Failed to generate questions after multiple attempts. Please ensure the syllabus is clear and the API key is valid.');
      }

      // If the error specifically mentions a "429" status code, or simply as a general retry mechanism, sleep for 10s.
      const isRateLimit = error.message && error.message.includes("429");
      if (isRateLimit || true) {
        console.log("sleeping")
        await sleep(15000);
        console.log("awake")
      }
    }
  }
}

/**
 * Generate highly encouraging and articulate feedback for the student based on their test performance.
 */
async function generateStudentFeedback(score, total, weakTopics) {
  try {
    const model = genAI.getGenerativeModel({ model: "gemini-2.5-flash" });

    // Convert weakTopics object to an array of topics or an empty string
    const weakTopicsList = Object.keys(weakTopics || {});
    const topicsString = weakTopicsList.length > 0 ? weakTopicsList.join(", ") : "None";

    const prompt = `
You are an encouraging and highly articulate teacher giving brief feedback to a student who just finished an online test.
They scored ${score} out of ${total}. 
Their weakest topics based on incorrect answers were: ${topicsString}.

Please write a very concise (3-4 sentences max), encouraging feedback paragraph. 
Praise their effort and performance (based on the score), but explicitly mention the specific weak topics they need to revise so they know what to focus on next.
Keep the tone constructive and professional.
`;

    const result = await model.generateContent(prompt);
    return result.response.text().trim();
  } catch (error) {
    console.error("Feedback Generation Error:", error);
    return "Great effort on completing the test! Please review your incorrect answers to identify topics for revision.";
  }
}

module.exports = {
  generateQuestionPool,
  generateStudentFeedback
};
