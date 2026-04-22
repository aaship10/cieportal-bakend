const express = require('express');
const router = express.Router();
const { requireAuth } = require('../middleware/auth');
const testController = require('../controllers/testController');

router.use(requireAuth());

// TEACHER routines
router.post('/', requireAuth(['TEACHER']), testController.createTest);
router.get('/:id', requireAuth(['TEACHER']), testController.getTestById);
router.patch('/:testId/timings', requireAuth(['TEACHER']), testController.updateTestTimings);
router.get('/:testId/results', requireAuth(['TEACHER']), testController.getTestResultsForTeacher);
router.put('/:testId/questions/:questionId', requireAuth(['TEACHER']), testController.updateQuestion);
router.delete('/:testId/questions/:questionId', requireAuth(['TEACHER']), testController.deleteQuestion);
router.patch('/:testId/publish', requireAuth(['TEACHER']), testController.publishTest);
router.delete('/:id', requireAuth(['TEACHER']), testController.deleteTest);

// Both
router.get('/', testController.getTests);

// STUDENT routines
router.post('/:testId/start', requireAuth(['STUDENT']), testController.startTest);
router.post('/:testId/submit-answer', requireAuth(['STUDENT']), testController.submitAnswer);
router.get('/:testId/result', requireAuth(['STUDENT']), testController.getTestResult);

module.exports = router;
