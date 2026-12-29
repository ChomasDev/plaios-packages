import assert from "node:assert/strict";
import test from "node:test";
import { describeSchedule, toExpression, toSchedule } from "../dist/web/input/schedule.js";

test("common cron expressions read as Italian sentences", () => {
  const sentences = {
    "0 18 * * 5": "Ogni venerdì alle 18:00",
    "0 9 * * 1-5": "Dal lunedì al venerdì alle 09:00",
    "30 8 * * MON,4": "Ogni lunedì e giovedì alle 08:30",
    "0 9,13,18 * * *": "Ogni giorno alle 09:00, 13:00 e 18:00",
    "15 7 1 * *": "Il giorno 1 di ogni mese alle 07:15",
    "0 8 25 12 *": "Ogni anno il 25 dicembre alle 08:00",
    "0 10 * * 7": "Ogni domenica alle 10:00",
    "*/15 * * * *": "Ogni 15 minuti",
    "0 */2 * * *": "Ogni 2 ore",
    "0 * * * *": "Ogni ora",
  };

  for (const [expression, sentence] of Object.entries(sentences)) {
    assert.equal(describeSchedule(expression), sentence);
  }
});

test("an expression without a simple reading stays an expression", () => {
  for (const expression of ["", "0 9 1 * 1", "0 9-17 * * *", "5/10 * * * *", "0 25 * * *", "0 9 0 * *", "0 9 1 0 *", "0 0 9 * * *"]) {
    assert.equal(describeSchedule(expression), undefined, expression);
  }
});

test("the form choices become a cron expression", () => {
  const schedule = { repeat: "weekly", time: "08:30", weekday: "1", custom: " 0 1 * * * " };

  assert.equal(toExpression(schedule), "30 8 * * 1");
  assert.equal(toExpression({ ...schedule, repeat: "weekdays" }), "30 8 * * 1-5");
  assert.equal(toExpression({ ...schedule, repeat: "daily" }), "30 8 * * *");
  assert.equal(toExpression({ ...schedule, repeat: "custom" }), "0 1 * * *");
});

test("editing starts from the same choices, or from the expression itself", () => {
  for (const [expression, repeat] of [["0 18 * * 5", "weekly"], ["5 9 * * 1-5", "weekdays"], ["30 7 * * *", "daily"], ["*/15 * * * *", "custom"]]) {
    const schedule = toSchedule(expression);
    assert.equal(schedule.repeat, repeat);
    assert.equal(toExpression(schedule), expression);
  }
});
