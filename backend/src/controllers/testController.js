const prisma = require('../db');
const { generateQuestionPool, generateStudentFeedback } = require('../services/geminiService');

// TEACHER: Create Test
async function createTest(req, res) {
  const { title, syllabus, subject, divisionId, testLength, scheduledDate, startTime, endTime } = req.body;
  const teacherId = req.user.id;

  try {
    // Basic validation
    if (!title || !syllabus || !subject || !divisionId) {
      return res.status(400).json({ error: "Missing required fields" });
    }

    const tQuestionsCount = parseInt(testLength, 10) || 10;

    if (tQuestionsCount < 1 || tQuestionsCount > 20) {
      return res.status(400).json({ error: "Please choose a number between 1 and 20 to ensure successful AI generation without timeouts." });
    }

    // Call Gemini to generate questions pool
    // This is a blocking operation, could take a few seconds
    const generatedQuestions = await generateQuestionPool(subject, syllabus, tQuestionsCount);

    if (!generatedQuestions || generatedQuestions.length === 0) {
      return res.status(500).json({ error: "Failed to generate questions pool." });
    }

    // Create the test and insert questions in a transaction
    const test = await prisma.test.create({
      data: {
        title,
        syllabus,
        subject,
        totalQuestions: tQuestionsCount, // Save as actual testLength
        teacherId,
        divisionId,
        scheduledDate: new Date(scheduledDate),
        startTime: new Date(startTime),
        endTime: new Date(endTime),
        questions: {
          create: generatedQuestions.map(q => ({
            text: q.text,
            options: q.options,
            correctAnswer: q.correctAnswer,
            difficulty: q.difficulty,
            subTopic: q.subTopic
          }))
        }
      }
    });

    res.status(201).json({ message: "Test created successfully", testId: test.id });
  } catch (error) {
    console.error("Create Test Error:", error);
    res.status(500).json({ error: error.message || "Failed to create test" });
  }
}

// GET Tests mapping based on Role
async function getTests(req, res) {
  try {
    const { role, id, divisionId } = req.user;

    // Student sees tests for their division
    if (role === 'STUDENT') {
      if (!divisionId) return res.status(400).json({ error: "Student not assigned to any division" });

      const tests = await prisma.test.findMany({
        where: { divisionId: divisionId, isPublished: true },
        include: { results: { where: { studentId: id } } }
      });
      return res.json(tests.map(t => {
        const { results, ...rest } = t;
        return { ...rest, hasAttempted: results.length > 0 };
      }));
    }

    // Teacher sees tests they created
    if (role === 'TEACHER') {
      const tests = await prisma.test.findMany({
        where: { teacherId: id },
        include: { division: true }
      });
      return res.json(tests);
    }

  } catch (error) {
    console.error("Get Tests Error:", error);
    res.status(500).json({ error: "Failed to fetch tests" });
  }
}

// STUDENT: Start a TestSession
async function startTest(req, res) {
  const { testId } = req.params;
  const studentId = req.user.id;

  try {
    const test = await prisma.test.findUnique({ where: { id: testId } });
    if (!test) return res.status(404).json({ error: "Test not found" });

    const now = new Date();
    if (now < test.startTime || now > test.endTime) {
      return res.status(403).json({ error: "This test is not currently available." });
    }

    const existingResult = await prisma.testResult.findFirst({ where: { testId, studentId } });
    if (existingResult) {
      return res.status(403).json({ error: "You have already completed this test." });
    }

    // Check if there is an active session
    let session = await prisma.testSession.findFirst({
      where: { testId, studentId, isCompleted: false },
      include: { answers: true }
    });

    if (!session) {
      session = await prisma.testSession.create({
        data: {
          testId,
          studentId,
          currentDifficulty: 'EASY',
          consecutiveCorrect: 0
        },
        include: { answers: true }
      });
    }

    // Determine the next question to show
    const nextQuestion = await getNextQuestion(session, testId);

    if (!nextQuestion) {
      return res.status(400).json({ error: "Could not find a suitable question or test is over." });
    }

    res.status(200).json({
      sessionId: session.id,
      question: {
        id: nextQuestion.id,
        text: nextQuestion.text,
        options: nextQuestion.options,
      },
      attemptedCount: session.answers.length,
      totalQuestions: test.totalQuestions
    });

  } catch (error) {
    console.error("Start Test Error:", error);
    res.status(500).json({ error: "Failed to start test" });
  }
}

// Helpers for the adaptive logic
const DIFFICULTY_LEVELS = ['EASY', 'MEDIUM', 'HARD'];

function getNextDifficulty(current, isCorrect, consecutiveCorrect) {
  let currentIndex = DIFFICULTY_LEVELS.indexOf(current);

  if (isCorrect) {
    if (consecutiveCorrect >= 2) {
      // UPGRADE!
      if (currentIndex < DIFFICULTY_LEVELS.length - 1) {
        return { nextDiff: DIFFICULTY_LEVELS[currentIndex + 1], resetConsecutive: true };
      }
    }
    // Stay same if we haven't hit 2, or if we are already maxed
    return { nextDiff: current, resetConsecutive: false };
  } else {
    // DOWNGRADE!
    if (currentIndex > 0) {
      return { nextDiff: DIFFICULTY_LEVELS[currentIndex - 1], resetConsecutive: true };
    }
    return { nextDiff: current, resetConsecutive: true }; // Reset consequence even if we stay at Easy
  }
}

async function getNextQuestion(session, testId) {
  // Grab all answers in session to exclude them
  const excludeQuestionIds = session.answers.map(a => a.questionId);

  // Try to find an unused question at the current difficulty
  let question = await prisma.question.findFirst({
    where: {
      testId,
      difficulty: session.currentDifficulty,
      id: { notIn: excludeQuestionIds }
    }
  });

  // Fallback: If no question exists for the exact difficulty, grab any available question
  if (!question) {
    question = await prisma.question.findFirst({
      where: {
        testId,
        id: { notIn: excludeQuestionIds }
      }
    });
  }
  return question;
}

// STUDENT: Submit an Answer
async function submitAnswer(req, res) {
  const { testId } = req.params;
  const { sessionId, questionId, selectedOption } = req.body;

  try {
    const session = await prisma.testSession.findUnique({
      where: { id: sessionId },
      include: { answers: true, test: true }
    });

    if (!session || session.isCompleted) {
      return res.status(400).json({ error: "Invalid or completed session" });
    }

    const question = await prisma.question.findUnique({ where: { id: questionId } });
    if (!question) return res.status(404).json({ error: "Question not found" });

    const isCorrect = (question.correctAnswer === selectedOption);

    // Save Student Answer
    await prisma.studentAnswer.create({
      data: {
        sessionId,
        questionId,
        selectedOption,
        isCorrect
      }
    });

    // Compute updated session answers to check if limit is reached
    const updatedAnswersCount = session.answers.length + 1;
    const isFinished = (updatedAnswersCount >= session.test.totalQuestions);

    if (isFinished) {
      // Calculate weak topics & generate TestResult
      const allAnswers = await prisma.studentAnswer.findMany({
        where: { sessionId },
        include: { question: true }
      });

      let score = 0;
      const weakTopicsMap = {};

      allAnswers.forEach(ans => {
        if (ans.isCorrect) score++;
        else {
          const st = ans.question.subTopic;
          if (st) {
            weakTopicsMap[st] = (weakTopicsMap[st] || 0) + 1;
          }
        }
      });

      // Prepare answers log to save
      const answersLog = allAnswers.map(ans => ({
        questionId: ans.questionId,
        selectedOption: ans.selectedOption,
        isCorrect: ans.isCorrect
      }));

      // Mark session complete
      await prisma.testSession.update({
        where: { id: sessionId },
        data: { isCompleted: true }
      });

      // Generate AI Feedback based on performance
      const generatedFeedback = await generateStudentFeedback(score, session.test.totalQuestions, weakTopicsMap);

      // Insert Result
      const result = await prisma.testResult.create({
        data: {
          studentId: session.studentId,
          testId: session.testId,
          score,
          total: session.test.totalQuestions,
          weakTopics: weakTopicsMap,
          answers: answersLog,
          studentFeedback: generatedFeedback
        }
      });

      return res.status(200).json({ status: "FINISHED", resultId: result.id });
    }

    // --- Adaptive Logic Application ---
    let newConsecutiveCorrect = isCorrect ? session.consecutiveCorrect + 1 : 0;

    // Calculate new difficulty based on Rules (2UP, 1DOWN)
    const { nextDiff, resetConsecutive } = getNextDifficulty(session.currentDifficulty, isCorrect, newConsecutiveCorrect);

    if (resetConsecutive) {
      newConsecutiveCorrect = 0;
    }

    const updatedSession = await prisma.testSession.update({
      where: { id: sessionId },
      data: {
        currentDifficulty: nextDiff,
        consecutiveCorrect: newConsecutiveCorrect
      },
      include: { answers: true }
    });

    // Provide next question immediately
    const nextQuestion = await getNextQuestion(updatedSession, testId);

    if (!nextQuestion) {
      // Edge case: no questions left in test pool
      return res.status(400).json({ error: "Question pool exhausted unexpectedly." });
    }

    res.status(200).json({
      status: "CONTINUE",
      question: {
        id: nextQuestion.id,
        text: nextQuestion.text,
        options: nextQuestion.options,
      },
      attemptedCount: updatedAnswersCount,
      totalQuestions: session.test.totalQuestions
    });

  } catch (error) {
    console.error("Submit Answer Error:", error);
    res.status(500).json({ error: "Failed to submit answer" });
  }
}

// GET Student Result
async function getTestResult(req, res) {
  const { testId } = req.params;
  const studentId = req.user.id;

  try {
    const result = await prisma.testResult.findFirst({
      where: { testId, studentId },
      include: { test: { include: { questions: true } } }
    });

    if (!result) return res.status(404).json({ error: "Result not found" });

    res.status(200).json(result);
  } catch (err) {
    res.status(500).json({ error: "Failed to fetch result" });
  }
}

// TEACHER: Get Test with Questions
async function getTestById(req, res) {
  const { id } = req.params;
  const teacherId = req.user.id;
  try {
    const test = await prisma.test.findUnique({
      where: { id: id },
      include: { questions: true }
    });
    if (!test || test.teacherId !== teacherId) return res.status(404).json({ error: "Test not found." });
    res.json(test);
  } catch (error) {
    res.status(500).json({ error: "Failed to fetch test." });
  }
}

// TEACHER: Update Question
async function updateQuestion(req, res) {
  const { questionId } = req.params;
  const { text, options, correctAnswer } = req.body;
  try {
    const question = await prisma.question.update({
      where: { id: questionId },
      data: { text, options, correctAnswer }
    });
    res.json(question);
  } catch (error) {
    res.status(500).json({ error: "Failed to update question." });
  }
}

// TEACHER: Delete Question
async function deleteQuestion(req, res) {
  const { questionId } = req.params;
  try {
    await prisma.question.delete({ where: { id: questionId } });
    res.json({ message: "Question deleted." });
  } catch (error) {
    res.status(500).json({ error: "Failed to delete question." });
  }
}

// TEACHER: Publish Test
async function publishTest(req, res) {
  const { testId } = req.params;
  try {
    await prisma.test.update({
      where: { id: testId },
      data: { isPublished: true }
    });
    res.json({ message: "Test published successfully." });
  } catch (error) {
    res.status(500).json({ error: "Failed to publish test." });
  }
}

// TEACHER: Update test timings
async function updateTestTimings(req, res) {
  const { testId } = req.params;
  const teacherId = req.user.id;
  const { scheduledDate, startTime, endTime } = req.body;

  try {
    const test = await prisma.test.findUnique({ where: { id: testId } });
    if (!test || test.teacherId !== teacherId) {
      return res.status(403).json({ error: "Forbidden or test not found." });
    }

    if (!scheduledDate || !startTime || !endTime) {
      return res.status(400).json({ error: "Missing required date/time fields" });
    }

    const updatedTest = await prisma.test.update({
      where: { id: testId },
      data: {
        scheduledDate: new Date(scheduledDate).toISOString(),
        startTime: new Date(`${scheduledDate}T${startTime}:00`).toISOString(),
        endTime: new Date(`${scheduledDate}T${endTime}:00`).toISOString()
      }
    });

    res.json({ message: "Test timings updated successfully.", test: updatedTest });
  } catch (error) {
    console.error("Update timings error:", error);
    res.status(500).json({ error: "Failed to update test timings." });
  }
}

// TEACHER: Get Test Results for a specific test
async function getTestResultsForTeacher(req, res) {
  const { testId } = req.params;
  const teacherId = req.user.id;

  try {
    const test = await prisma.test.findUnique({ where: { id: testId } });
    if (!test || test.teacherId !== teacherId) {
      return res.status(403).json({ error: "Forbidden or test not found." });
    }

    const results = await prisma.testResult.findMany({
      where: { testId },
      include: {
        student: {
          select: {
            name: true,
            enrollmentNumber: true,
          }
        }
      },
      orderBy: {
        score: 'desc'
      }
    });

    res.json(results);
  } catch (error) {
    console.error("Get test results error:", error);
    res.status(500).json({ error: "Failed to fetch student results." });
  }
}

// TEACHER: Delete Test entirely
async function deleteTest(req, res) {
  const { id } = req.params;
  const teacherId = req.user.id;

  try {
    const test = await prisma.test.findUnique({ where: { id } });
    if (!test || test.teacherId !== teacherId) {
      return res.status(403).json({ error: "Forbidden or test not found." });
    }

    // Delete in a transaction because of related questions, sessions, results, answers
    await prisma.$transaction([
      prisma.studentAnswer.deleteMany({ where: { session: { testId: id } } }),
      prisma.testSession.deleteMany({ where: { testId: id } }),
      prisma.testResult.deleteMany({ where: { testId: id } }),
      prisma.question.deleteMany({ where: { testId: id } }),
      prisma.test.delete({ where: { id } })
    ]);

    res.json({ message: "Test deleted successfully." });
  } catch (error) {
    console.error("Delete test error:", error);
    res.status(500).json({ error: "Failed to delete test." });
  }
}

module.exports = {
  createTest,
  getTests,
  startTest,
  submitAnswer,
  getTestResult,
  getTestById,
  updateQuestion,
  deleteQuestion,
  publishTest,
  updateTestTimings,
  getTestResultsForTeacher,
  deleteTest
};
