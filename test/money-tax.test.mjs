import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toThousandths, withVat, money, vatOf, unitPriceText } from '../client/src/money.ts';

test('VAT and total of an amount: $15,075.00 -> $2,412.00 + $17,487.00', () => {
    assert.equal(money(vatOf('15075.00')), '$2,412.00');
    assert.equal(money(withVat('15075.00')), '$17,487.00');
});

test('a $5.00 price carries $0.80 VAT and totals $5.80', () => {
    assert.equal(money(vatOf('5.000')), '$0.80');
    assert.equal(unitPriceText(toThousandths(withVat('5.000'))), '$5.80');
});

test('tax-included price preserves thousandths (0.258 -> 0.299) and does not drop cents on large totals', () => {
    assert.equal(unitPriceText(toThousandths(withVat('0.258'))), '$0.299');
    assert.equal(money(withVat('2837591.97')), '$3,291,606.69');
    assert.equal(toThousandths('0.2995'), '0.300');
});

test('missing data stays null', () => {
    assert.equal(vatOf(null), null);
    assert.equal(withVat(null), null);
    assert.equal(toThousandths(null), null);
});
