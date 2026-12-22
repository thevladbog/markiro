import { expect, test, type Locator } from "@playwright/test";

for (const width of [320, 390, 412, 768, 1440, 1920, 3440])
  for (const theme of ["light", "dark"]) {
    test(`Autonom layout at ${width}px in ${theme}`, async ({ page }) => {
      await page.setViewportSize({ width, height: 1100 });
      await page.emulateMedia({ reducedMotion: "no-preference" });
      for (const path of ["/", "/en/", "/skachat/", "/stoimost/"]) {
        await page.goto(path);
        await page.evaluate((t) => (document.documentElement.dataset.theme = t), theme);
        await page.evaluate(() => document.fonts.ready);
        expect(
          await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
          path,
        ).toBe(true);
        await expect(page.locator("main")).toHaveCount(1);
        if (path === "/") {
          await expect(page.getByRole("heading", { level: 1 })).toHaveText(
            "Маркировка на производстве",
          );
          for (const screen of ["cider", "tsd-work-dark"]) {
            const img = page.locator(`.hero [data-screen="${screen}"] .display img`);
            await expect(img).toBeVisible();
            await expect
              .poll(() => img.evaluate((el: HTMLImageElement) => el.naturalWidth))
              .toBeGreaterThan(0);
          }
          await expect(page.locator("#roleInfo")).toContainText(
            "Один оператор работает на ПК, второй — на ТСД",
          );
          const work = await page.locator("#produkt").boundingBox(),
            office = await page.locator("#bez-oblaka").boundingBox();
          expect(work!.y).toBeLessThan(office!.y);
          const clients = page.locator(".partners .logos img:visible");
          await expect(clients).toHaveCount(2);
          for (const client of await clients.all()) {
            await expect(client).toBeVisible();
            const rect = await client.boundingBox();
            if (!rect) throw new Error("Missing client logo");
            expect(rect.x).toBeGreaterThanOrEqual(0);
            expect(rect.x + rect.width).toBeLessThanOrEqual(width);
          }
        }
        if (width >= 1000 && path !== "/skachat/") {
          const buttons = await page
            .locator(
              path === "/" || path === "/en/"
                ? ".planGrid .price .cta"
                : ".ax-prices__grid .ax-plan__actions > .ax-btn",
            )
            .evaluateAll((es) => es.map((e) => e.getBoundingClientRect().top));
          expect(buttons, path).toHaveLength(path === "/stoimost/" ? 3 : 4);
          expect(Math.max(...buttons) - Math.min(...buttons)).toBeLessThanOrEqual(1);
        }
      }
    });
  }

test("launch FAQ keeps the heading and questions in one column and supports keyboard toggling", async ({
  page,
}) => {
  await page.goto("/#faq");
  if (await page.locator("[data-consent-panel]").isVisible()) {
    await page.locator("[data-consent-reject]").click();
  }
  await page.evaluate(() => document.fonts.ready);
  const title = page.getByRole("heading", { name: "Вопросы о запуске" });
  const first = page.locator("#voprosy summary").first();
  const heading = await title.boundingBox();
  const row = await first.boundingBox();
  if (!heading || !row) throw new Error("Missing launch FAQ");
  expect(heading.y + heading.height).toBeLessThanOrEqual(row.y);
  expect(Math.abs(heading.x - row.x)).toBeLessThan(1);
  await first.focus();
  await page.keyboard.press("Enter");
  const answer = page.locator("#trial-help p");
  await expect(answer).toBeVisible();
  await expect(first.locator(".vertical")).toHaveCSS("display", "none");
  await page.keyboard.press("Space");
  await expect(answer).toBeHidden();
  await expect(first.locator(".vertical")).not.toHaveCSS("display", "none");
});

test("footers show the Markiro registration in the Rospatent register", async ({ page }) => {
  for (const route of ["/", "/stoimost/", "/skachat/", "/faq/", "/en/", "/en/faq/"]) {
    await page.goto(route);
    const footer = page.locator("footer");
    await expect(footer).toContainText(route.startsWith("/en/") ? "Rospatent" : "Роспатента");
    await expect(footer).toContainText(
      route.startsWith("/en/")
        ? "No. 2026693650 dated 29 October 2026"
        : "№ 2026693650 от 29.10.2026",
    );
    await expect(footer.locator('time[datetime="2026-10-29"]')).toBeVisible();
    expect(await footer.evaluate((el) => el.scrollWidth <= el.clientWidth), route).toBe(true);
  }
});

test("download footer reaches the bottom and mobile email is above the fold", async ({ page }) => {
  for (const viewport of [
    { width: 1920, height: 1600 },
    { width: 390, height: 844 },
  ]) {
    await page.setViewportSize(viewport);
    await page.goto("/skachat/");
    const consent = page.locator("[data-consent-panel]");
    if (await consent.isVisible()) {
      if (viewport.width === 390)
        expect((await consent.boundingBox())!.height).toBeLessThanOrEqual(220);
      await page.locator("[data-consent-reject]").click();
    }
    const footer = await page.locator("footer").boundingBox(),
      main = await page.locator("main").boundingBox();
    expect(footer!.y + footer!.height).toBeGreaterThanOrEqual(viewport.height - 1);
    expect(footer!.y).toBeGreaterThanOrEqual(main!.y + main!.height - 1);
    if (viewport.width === 390) {
      const email = await page.locator("#download-email").boundingBox(),
        form = await page.locator("[data-lead-form]").boundingBox();
      expect(form!.y).toBeLessThanOrEqual(600);
      expect(email!.y + email!.height).toBeLessThanOrEqual(844);
    }
  }
});

test("office screenshot enlarges and Escape returns keyboard focus", async ({ page }) => {
  await page.goto("/");
  await page.locator("[data-consent-reject]").click();
  const open = page.locator('.taskView [data-screen="office"]');
  await open.click();
  await expect(page.locator("#viewer")).toBeVisible();
  const overflow = () =>
    page
      .locator("#screen")
      .evaluate((el) =>
        Math.max(el.scrollWidth - el.clientWidth, el.scrollHeight - el.clientHeight),
      );
  await expect(page.locator("#scale")).toHaveText("Крупнее");
  expect(await overflow()).toBeLessThanOrEqual(1);
  await page.locator("#scale").click();
  expect(await overflow()).toBeGreaterThan(1);
  await page.locator("#scale").click();
  expect(await overflow()).toBeLessThanOrEqual(1);
  await expect
    .poll(() =>
      page.locator("#viewer .display img").evaluate((el: HTMLImageElement) => el.naturalWidth),
    )
    .toBeGreaterThan(0);
  await page.keyboard.press("Escape");
  await expect(page.locator("#viewer")).not.toBeVisible();
  await expect(open).toBeFocused();
});

test("download never contains a third-party captcha", async ({ page }) => {
  await page.goto("/skachat/");
  await expect(page.locator(".smart-captcha")).toHaveCount(0);
  await expect(page.locator("[data-lead-fields]")).toBeEnabled();
  await expect(page.locator("body")).not.toContainText("SmartCaptcha");
});

test.describe("mobile device preview", () => {
  test.use({ viewport: { width: 412, height: 823 }, deviceScaleFactor: 1.75 });
  test("reserves the footer links without loading their bold face above the fold", async ({
    page,
  }) => {
    // A Playwright trace snapshot can force offscreen layout. Observe the first
    // skipped render in the page itself, before the trace reads the footer.
    await page.addInitScript(() => {
      document.addEventListener(
        "contentvisibilityautostatechange",
        (event) => {
          const grid = event.target;
          if (!(grid instanceof HTMLElement) || !grid.matches(".v4-footer__grid")) return;
          if (!("skipped" in event && event.skipped) || grid.dataset.firstSkip) return;
          grid.dataset.firstSkip = [...document.fonts].some(
            (font) => font.weight === "700" && font.status !== "unloaded",
          )
            ? "loaded"
            : "deferred";
        },
        true,
      );
    });
    await page.goto("/");
    const footer = page.locator(".v4-footer__grid");
    await expect(footer).toHaveAttribute("data-first-skip", "deferred");
    const height = () => footer.evaluate((el) => el.getBoundingClientRect().height);
    const reserved = await height();
    const boldLoaded = () =>
      page.evaluate(() =>
        [...document.fonts].some(
          (font) =>
            font.family === "IBM Plex Sans" && font.weight === "700" && font.status === "loaded",
        ),
      );
    await footer.scrollIntoViewIfNeeded();
    await expect(footer.getByText("Продукт", { exact: true })).toBeInViewport();
    await expect.poll(boldLoaded).toBe(true);
    expect(Math.abs((await height()) - reserved)).toBeLessThan(8);
  });
  test("serves a station screenshot close to the visible screen's pixel width", async ({
    page,
  }) => {
    await page.goto("/");
    const preview = page.locator(".hero .pc .display img");
    const sizes = await preview.evaluate(async (img: HTMLImageElement) => {
      await img.decode();
      const bitmap = await createImageBitmap(img);
      const width = bitmap.width;
      bitmap.close();
      return { width, target: img.getBoundingClientRect().width * devicePixelRatio };
    });
    expect(sizes.width).toBeGreaterThanOrEqual(sizes.target * 0.9);
    expect(sizes.width).toBeLessThanOrEqual(sizes.target * 1.15);
    const station = page.locator("#deskView .display img");
    await station.scrollIntoViewIfNeeded();
    await station.evaluate((img: HTMLImageElement) => img.decode());
    const source = (img: HTMLImageElement) => img.currentSrc;
    expect(await station.evaluate(source)).toBe(await preview.evaluate(source));
  });
});

test("direct links choose the matching demo and unrelated anchors keep the current step", async ({
  page,
}) => {
  await page.goto("/#packing");
  const heading = page.locator("#officeHeading");
  await expect(heading).toHaveText("Упаковка на станции");
  await page.goto("/#work");
  await expect(heading).toHaveText("Управляйте сменой из офиса");
  await page.goto("/#office");
  await expect(page.locator(".taskCopy")).toContainText("540 из 1 200");
  await page.goto("/#prices");
  await expect(page.locator(".taskCopy")).toContainText("540 из 1 200");
  await page.goto("/#station");
  await expect(heading).toHaveText("В коробе 11 из 12");
});

test("production demo goes from station to the matching document and back", async ({ page }) => {
  await page.goto("/");
  await page.locator("[data-consent-reject]").click();
  await page.locator('.hero a[href="#station"]:visible').click();
  await expect(page.locator("#officeHeading")).toHaveText("В коробе 11 из 12");
  await page.locator(".demoNext").click();
  await expect(page.locator(".taskCopy")).toContainText("540 из 1 200");
  await page.locator(".demoNext").click();
  await expect(page.locator("#proof [aria-pressed=true]")).toHaveText("Документ");
  await page.goBack();
  await expect(page.locator("#viewer")).not.toBeVisible();
  await expect(page.locator(".taskCopy")).toContainText("540 из 1 200");
});

test("keeps an exchange quote when returning and never sends it through the base invoice form", async ({
  page,
}) => {
  await page.goto("/");
  await page.locator("[data-consent-reject]").click();
  await page.locator("#startExchange").click();
  await expect(page.locator("#chzOption")).toBeChecked();
  await expect(page.locator("#total")).toHaveText("78 000 ₽");
  await page.locator("#invoice").click();
  await expect(page.locator("#siteForm")).not.toBeVisible();
  await expect(page.locator("#email")).toHaveAttribute("href", /^mailto:hello@markiro\.app/);
  await page.locator("#returnCalc").click();
  await page.locator("#selection .close").click();
  await expect(page.locator("#saved-start")).toContainText("78 000 ₽");
  await page.locator("#plan-start .cta").click();
  await page.locator("#base").click();
  await expect(page.locator("#next")).toHaveText("60 000 ₽");
  await page.locator("#invoice").click();
  await expect(page.locator("#siteForm")).toHaveAttribute("href", "/stoimost/?tarif=start#schet");
});

// Read the painted foreground and the closest opaque panel, including CSS color-mix.
async function textContrast(item: Locator) {
  return item.evaluate((el) => {
    const ctx = document.createElement("canvas").getContext("2d");
    if (!ctx) throw new Error("Missing canvas");
    const luminance = (color: string) => {
      ctx.fillStyle = color;
      ctx.fillRect(0, 0, 1, 1);
      const rgba = ctx.getImageData(0, 0, 1, 1).data;
      return [0.2126, 0.7152, 0.0722].reduce((sum, weight, index) => {
        const c = (rgba[index] ?? 0) / 255;
        return sum + weight * (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
      }, 0.05);
    };
    let bg: Element = el;
    while (bg.parentElement && getComputedStyle(bg).backgroundColor === "rgba(0, 0, 0, 0)")
      bg = bg.parentElement;
    const ratio =
      luminance(getComputedStyle(el).color) / luminance(getComputedStyle(bg).backgroundColor);
    return Math.max(ratio, 1 / ratio);
  });
}

for (const theme of ["light", "dark"] as const) {
  test(`landing controls keep contrast in ${theme} mode`, async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 945 });
    await page.emulateMedia({ colorScheme: theme, reducedMotion: "reduce" });
    await page.goto("/");
    await page.locator("[data-consent-reject]").click();
    const check = async (selector: string) => {
      for (const el of await page.locator(selector).all()) {
        await expect(el).toBeVisible();
        expect.soft(await textContrast(el), selector).toBeGreaterThanOrEqual(4.5);
        await el.hover();
        await el.focus();
        expect.soft(await textContrast(el), selector + " hover").toBeGreaterThanOrEqual(4.5);
      }
    };
    await check(".hero .actions .cta");
    await page.locator('[data-role="tsd"]').click();
    await check(".workplaces .modes button");
    await page.locator("#enlargeTSD").click();
    await check("#viewer p, #peer button, #handParts button, #viewer .close");
    await page.locator("#peer button").first().click();
    await check("#viewer p, #peer button, #parts button");
    await page.keyboard.press("Escape");
    await page.locator("#plan-line .cta").click();
    await check("#selection .close, #launchModes button, #invoice, #approval, #try");
    await page.keyboard.press("Escape");
    for (const [path, selector] of [
      ["/stoimost/", ".ax-plan--recommended .ax-plan__month"],
      ["/stati/markirovka-piva-2026/", ".article-hero__media figcaption"],
    ] as const) {
      await page.goto(path);
      expect(await textContrast(page.locator(selector)), selector).toBeGreaterThanOrEqual(4.5);
    }
    for (const path of ["/", "/en/"]) {
      await page.goto(path);
      const logos = page.locator(".partners .logos");
      await logos.scrollIntoViewIfNeeded();
      await expect(logos).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
      const images = logos.locator("img:visible");
      await expect(images).toHaveCount(2);
      for (const image of await images.all()) {
        const url = await image.evaluate(async (el: HTMLImageElement) => {
          await el.decode();
          return el.currentSrc;
        });
        expect(url.includes("-white.")).toBe(theme === "dark");
      }
    }
  });
}

test("handheld fills a centered portrait frame both alone and next to the PC", async ({ page }) => {
  await page.goto("/");
  await page.locator("[data-consent-reject]").click();
  for (const width of [390, 549, 768, 1280, 1920]) {
    await page.setViewportSize({ width, height: 900 });
    for (const mode of ["tsd", "together"]) {
      await page.locator(`[data-role="${mode}"]`).click();
      const bounds = await page.locator("#handView .device").evaluate((el) => {
        const rect = (s: string) => el.querySelector(s)?.getBoundingClientRect();
        const shell = rect(".case"),
          screen = rect(".display"),
          area = el.closest(".workDevices")?.getBoundingClientRect();
        if (!shell || !screen || !area) throw new Error("missing terminal");
        return {
          overflow: shell.bottom - area.bottom,
          offset: screen.left - shell.left - (shell.right - screen.right),
          ratio: screen.width / screen.height,
        };
      });
      expect(bounds.overflow).toBeLessThan(1);
      expect(Math.abs(bounds.offset)).toBeLessThan(1);
      expect(bounds.ratio).toBeCloseTo(360 / 800, 2);
    }
  }
});

test("calculator keeps counter and action rows inside their panels", async ({ page }) => {
  await page.goto("/");
  await page.locator("[data-consent-reject]").click();
  for (const [width, height] of [
    [584, 827],
    [390, 844],
    [320, 568],
    [844, 390],
  ] as const) {
    await page.setViewportSize({ width, height });
    await page.locator("#plan-line .cta").click();
    const header = page.locator("#selection .details");
    const inset = await header.evaluate(
      (el) =>
        (el.querySelector(".counter")?.getBoundingClientRect().top ?? 0) -
        el.getBoundingClientRect().top,
    );
    expect(inset).toBeGreaterThanOrEqual(4);
    await page.locator("#options summary").click();
    await page.locator("#newLine").check();
    await page.locator("#brand").check();
    await header.evaluate((el) => (el.scrollTop = el.scrollHeight));
    for (const selector of ["#selection .extras", "#invoice", "#approval", "#try"]) {
      const el = page.locator(selector);
      await el.scrollIntoViewIfNeeded();
      await expect(el).toBeInViewport({ ratio: 0.99 });
      expect(
        await el.evaluate((node) => node.scrollHeight - node.clientHeight),
      ).toBeLessThanOrEqual(1);
    }
    await page.keyboard.press("Escape");
  }
});

test("wide hero keeps the original scale of the printer and boxes", async ({ page }) => {
  await page.setViewportSize({ width: 3440, height: 1440 });
  await page.goto("/");
  const frame = page.locator(".hero .wallFrame");
  await expect(frame).toBeVisible();
  expect(
    await frame.evaluate((el) => {
      const scene = getComputedStyle(el, "::before");
      return [scene.borderImageSource.includes("scene."), scene.borderImageWidth];
    }),
  ).toEqual([true, "0 520px"]);
});

test("English production demo and price request stay in English", async ({ page }) => {
  await page.goto("/en/");
  await page.locator("[data-consent-reject]").click();
  await page.locator('[data-role="tsd"]').click();
  await expect(page.locator("#roleInfo")).toContainText("Run a shift on a handheld");
  await page.locator("#enlargeTSD").click();
  await expect(page.locator("#caption")).toHaveText("Production shift on a handheld");
  await page.locator("#handParts button").last().click();
  await expect(page.locator("#viewer")).not.toContainText(/[а-яё]/iu);
  await page.keyboard.press("Escape");
  await page.locator('.hero a[href="#station"]:visible').click();
  await expect(page.locator("#officeHeading")).toHaveText("11 of 12 bottles packed");
  await page.locator(".demoNext").click();
  await expect(page.locator(".taskCopy")).toContainText("540 of 1,200");
  await page.locator(".demoNext").click();
  await expect(page.locator("#proof [aria-pressed=true]")).toHaveText("Document");
  await page.keyboard.press("Escape");
  await page.locator("#startExchange").click();
  await expect(page.locator("#total")).toHaveText("78 000 RUB");
  await page.locator("#launchModes button").nth(1).click();
  await expect(page.locator("#total")).toHaveText("108 000 RUB");
  await expect(page.locator("#next")).toHaveText("78 000 RUB");
  await page.locator("#invoice").click();
  await expect(page.locator("#request")).not.toContainText(/[а-яё]/iu);
  await expect(page.locator("#copyText")).toHaveValue(/Annual renewal — 78 000 RUB/);
  await expect(page.locator("#siteForm")).not.toBeVisible();
  await expect(page.locator("#email")).toHaveAttribute("href", /^mailto:hello@markiro\.app/);
});
