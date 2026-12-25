import EvaluationComparison from '../EvaluationComparison';

describe('EvaluationComparison', () => {
  describe('compareNumbers', () => {
    it('should return true for greater than comparison', () => {
      expect(EvaluationComparison.compareNumbers(5, 3, 'gt')).toBe(true);
    });

    it('should return false for less than comparison', () => {
      expect(EvaluationComparison.compareNumbers(2, 3, 'gt')).toBe(false);
    });

    it('should handle null values', () => {
      expect(EvaluationComparison.compareNumbers(null, 3, 'gt')).toBe(false);
    });

    it('should handle non-numeric values', () => {
      expect(EvaluationComparison.compareNumbers('a', 3, 'gt')).toBe(false);
    });

    it.each([
      ['10', '9', 'gt', true],
      ['10', '9', 'gte', true],
      ['10', '9', 'lt', false],
      ['10', '9', 'lte', false],
      ['1.0', '1', 'gte', true],
      ['1', '1.0', 'gte', true],
    ])(
      'should compare numeric strings by value: %s %s %s',
      (left, right, operator, expected) => {
        expect(EvaluationComparison.compareNumbers(left, right, operator)).toBe(
          expected,
        );
      },
    );
  });

  describe('compareVersions', () => {
    it('should return true for version greater than comparison', () => {
      expect(
        EvaluationComparison.compareVersions('1.2.0', '1.1.9', 'version_gt'),
      ).toBe(true);
    });

    it('should return false for version less than comparison', () => {
      expect(
        EvaluationComparison.compareVersions('1.0.0', '1.0.1', 'version_gt'),
      ).toBe(false);
    });

    it('should handle null values', () => {
      expect(
        EvaluationComparison.compareVersions(null, '1.0.0', 'version_gt'),
      ).toBe(false);
    });

    it.each([
      ['1.x', '1.5', 'version_eq'],
      ['1.x', '1.5', 'version_neq'],
      ['v1.0.0', '2.0.0', 'version_gte'],
      ['2.0.0', 'v1.0.0', 'version_lte'],
      ['1.2rc1', '1.2', 'version_eq'],
      ['1.', '1.0', 'version_eq'],
    ])(
      'should not match when a segment is not a number: %s %s %s',
      (left, right, operator) => {
        expect(
          EvaluationComparison.compareVersions(left, right, operator),
        ).toBe(false);
      },
    );

    it('should ignore segments after the first difference', () => {
      expect(
        EvaluationComparison.compareVersions('2.0.x', '1.0.0', 'version_gt'),
      ).toBe(true);
    });

    it('should ignore the suffix and missing segments', () => {
      expect(
        EvaluationComparison.compareVersions('1.2.0-beta', '1.2', 'version_eq'),
      ).toBe(true);
    });
  });

  describe('compareStringInArray', () => {
    it('should return true if string is in array', () => {
      expect(
        EvaluationComparison.compareStringInArray(
          'apple',
          ['apple', 'banana'],
          'any',
        ),
      ).toBe(true);
    });

    it('should return false if string is not in array', () => {
      expect(
        EvaluationComparison.compareStringInArray(
          'cherry',
          ['apple', 'banana'],
          'any',
        ),
      ).toBe(false);
    });

    it('should handle non-array inputs', () => {
      expect(
        EvaluationComparison.compareStringInArray(
          'apple',
          'not an array',
          'any',
        ),
      ).toBe(false);
    });
  });

  describe('compareStringWithRegEx', () => {
    it('should return true if string matches regex', () => {
      expect(
        EvaluationComparison.compareStringWithRegEx('hello world', '^hello'),
      ).toBe(true);
    });

    it('should return false if string does not match regex', () => {
      expect(
        EvaluationComparison.compareStringWithRegEx('goodbye world', '^hello'),
      ).toBe(false);
    });
  });

  describe('compareTime', () => {
    it('should return true if left time is before right time', () => {
      expect(
        EvaluationComparison.compareTime('2023-01-01', '2023-01-02', 'before'),
      ).toBe(true);
    });

    it('should return false if left time is not before right time', () => {
      expect(
        EvaluationComparison.compareTime('2023-01-02', '2023-01-01', 'before'),
      ).toBe(false);
    });

    it('should handle invalid date formats', () => {
      expect(
        EvaluationComparison.compareTime(
          'invalid date',
          '2023-01-01',
          'before',
        ),
      ).toBe(false);
    });
  });

  describe('arrayHasValue', () => {
    it('should return true if array has the value', () => {
      expect(EvaluationComparison.arrayHasValue([1, 2, 3], ['2'])).toBe(true);
    });

    it('should return false if array does not have the value', () => {
      expect(EvaluationComparison.arrayHasValue([1, 2, 3], ['4'])).toBe(false);
    });
  });

  describe('arrayHasAllValues', () => {
    it('should return true if array has all values', () => {
      expect(
        EvaluationComparison.arrayHasAllValues([1, 2, 3], ['1', '2']),
      ).toBe(true);
    });

    it('should return false if array does not have all values', () => {
      expect(
        EvaluationComparison.arrayHasAllValues([1, 2, 3], ['1', '4']),
      ).toBe(false);
    });
  });
});
