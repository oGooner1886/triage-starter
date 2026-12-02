import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { createAppServer } from "./server.mjs";

let server;
let baseUrl;

before(async () => {
  server = createAppServer();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  baseUrl = `http://127.0.0.1:${port}`;
});

after(async () => {
  await new Promise((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  );
});

async function postTriage(body) {
  const response = await fetch(`${baseUrl}/api/triage`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
  return {
    status: response.status,
    json: await response.json(),
  };
}

describe("POST /api/triage — корректные заявки", () => {
  it("возвращает ready для темы delivery", async () => {
    const { status, json } = await postTriage({ text: "Когда будет доставка заказа?" });
    assert.equal(status, 200);
    assert.equal(json.status, "ready");
    assert.equal(json.topic, "delivery");
    assert.equal(typeof json.draft, "string");
    assert.ok(json.draft.trim().length > 0);
  });

  it("возвращает ready для темы pricing", async () => {
    const { status, json } = await postTriage({ text: "Уточните стоимость подписки" });
    assert.equal(status, 200);
    assert.equal(json.status, "ready");
    assert.equal(json.topic, "pricing");
    assert.ok(json.draft.trim().length > 0);
  });

  it("возвращает ready для темы other", async () => {
    const { status, json } = await postTriage({ text: "Здравствуйте, нужна консультация" });
    assert.equal(status, 200);
    assert.equal(json.status, "ready");
    assert.equal(json.topic, "other");
    assert.ok(json.draft.trim().length > 0);
  });
});

describe("POST /api/triage — валидация входа (400 invalid_input)", () => {
  const invalidPayloads = [
    ["пустая строка", { text: "" }],
    ["строка из пробелов", { text: "   \t\n  " }],
    ["отсутствует поле text", {}],
    ["text — число", { text: 123 }],
    ["text — null", { text: null }],
    ["text — массив", { text: ["доставка"] }],
    ["битый JSON", "{broken json"],
    ["пустое тело запроса", ""],
    ["JSON null", "null"],
    ["JSON массив", "[]"],
  ];

  for (const [label, payload] of invalidPayloads) {
    it(`отклоняет некорректный ввод: ${label}`, async () => {
      const { status, json } = await postTriage(payload);
      assert.equal(status, 400);
      assert.deepEqual(json, { status: "invalid_input" });
    });
  }
});

describe("POST /api/triage — сбои модели (200 manual_review)", () => {
  const expectedManualReview = {
    status: "manual_review",
    topic: null,
    draft: null,
  };

  it("возвращает manual_review при таймауте модели быстрее 1200 мс", async () => {
    const startedAt = performance.now();
    const { status, json } = await postTriage({ text: "[timeout] Где мой заказ?" });
    const elapsedMs = performance.now() - startedAt;

    assert.equal(status, 200);
    assert.deepEqual(json, expectedManualReview);
    assert.ok(
      elapsedMs >= 250 && elapsedMs < 800,
      `Ожидался таймаут ~300 мс, фактически прошло ${Math.round(elapsedMs)} мс`,
    );
  });

  it("возвращает manual_review при ошибке модели ([error])", async () => {
    const { status, json } = await postTriage({ text: "[error] Сбой провайдера" });
    assert.equal(status, 200);
    assert.deepEqual(json, expectedManualReview);
  });

  it("возвращает manual_review при невалидном JSON от модели ([bad-json])", async () => {
    const { status, json } = await postTriage({ text: "[bad-json] Проверьте заявку" });
    assert.equal(status, 200);
    assert.deepEqual(json, expectedManualReview);
  });

  it("возвращает manual_review при недопустимой теме ([bad-topic])", async () => {
    const { status, json } = await postTriage({ text: "[bad-topic] Хочу возврат" });
    assert.equal(status, 200);
    assert.deepEqual(json, expectedManualReview);
  });

  it("возвращает manual_review при пустом черновике ([empty-draft])", async () => {
    const { status, json } = await postTriage({ text: "[empty-draft] Вопрос по заказу" });
    assert.equal(status, 200);
    assert.deepEqual(json, expectedManualReview);
  });
});

describe("Маршрутизация", () => {
  it("отдаёт HTML-страницу по GET /", async () => {
    const response = await fetch(`${baseUrl}/`);
    assert.equal(response.status, 200);
    assert.match(response.headers.get("content-type") ?? "", /text\/html/);
    const body = await response.text();
    assert.match(body, /Входящие заявки/);
  });

  it("возвращает 404 для неизвестного маршрута", async () => {
    const response = await fetch(`${baseUrl}/api/unknown`);
    assert.equal(response.status, 404);
    assert.deepEqual(await response.json(), { status: "not_found" });
  });
});
