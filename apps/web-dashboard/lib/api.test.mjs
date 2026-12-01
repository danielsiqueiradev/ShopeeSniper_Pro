import assert from "node:assert/strict";
import { test } from "node:test";
import { analyticsNumber } from "./api.ts";

test("analytics inputs accept Portuguese decimals and zero costs", () => {
  assert.equal(analyticsNumber(" 49,90 ", "preço"), 49.9);
  assert.equal(analyticsNumber("4.5", "rating", { max: 5 }), 4.5);
  assert.equal(analyticsNumber("0", "custo"), 0);
});

test("analytics inputs reject partial, fractional-count, and out-of-range values", () => {
  for (const input of ["", "12,3,4", "12 reais", "-1"]) {
    assert.throws(() => analyticsNumber(input, "preço"), /Valor inválido: preço/);
  }
  assert.throws(() => analyticsNumber("4,5", "vendas", { integer: true }));
  assert.throws(() => analyticsNumber("101", "chat", { max: 100 }));
});
