import { expect, test } from "@playwright/test";
import { FakeApi } from "./fakeApi.ts";

test("change the bucket and test the connection", async ({ page }) => {
  const api = new FakeApi();
  api.on("POST /api/influx/test", () => ({
    ok: true,
    message: "Verbunden – Bucket lesbar und beschreibbar",
  }));
  await api.install(page);
  await page.goto("/influx");
  await expect(page.getByLabel("Bucket")).toHaveValue("solar");
  await expect(page.getByText("•••••••• gespeichert")).toBeVisible();

  await page.getByLabel("Bucket").fill("solar2");
  await page.getByRole("button", { name: "Verbindung testen" }).click();
  await expect(page.getByText("Verbunden – Bucket lesbar und beschreibbar")).toBeVisible();
  const test1 = api.calls.find((c) => c.path === "/api/influx/test");
  expect(test1?.body).toEqual({ url: "http://influxdb:8086", org: "home", bucket: "solar2" }); // token kept

  await page.getByRole("button", { name: "Speichern" }).click();
  await expect(page.getByText(/Gespeichert\. Die nächsten Importe/)).toBeVisible();
  expect(api.influx.bucket).toBe("solar2");
  expect(api.influx.tokenSet).toBe(true);
});
