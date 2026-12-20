const userService = require('../src/services/userService');
test('exports', () => { expect(typeof userService.login).toBe('function'); });
