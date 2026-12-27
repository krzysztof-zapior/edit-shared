// Development aid: the pictures on the cards of a library tab, side by side, as a base64 PNG.
export async function libraryShot(tabSelector: string, tabIndex: number): Promise<{ png: string; cards: number; names: string[] }> {
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  await sleep(2000);
  document.querySelectorAll<HTMLButtonElement>(tabSelector)[tabIndex]?.click();
  await sleep(1200);
  const cards = [...document.querySelectorAll<HTMLElement>(".library-list .library-item")];
  const shots = cards.map((c) => c.querySelector("canvas")).filter((c): c is HTMLCanvasElement => !!c);
  const sheet = document.createElement("canvas");
  sheet.width = 150 * Math.max(1, shots.length);
  sheet.height = 89;
  const g = sheet.getContext("2d")!;
  g.fillStyle = "#1a1d26";
  g.fillRect(0, 0, sheet.width, sheet.height);
  shots.forEach((c, i) => g.drawImage(c, i * 150 + 5, 5, 140, 79));
  return { png: sheet.toDataURL("image/png").split(",")[1], cards: cards.length, names: cards.map((c) => c.querySelector(".library-name")?.textContent ?? "?") };
}
