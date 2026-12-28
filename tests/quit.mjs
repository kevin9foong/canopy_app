/** The question that Quit asks while a shell or a task runs. */
export const quitQuestion = (page) =>
  page.getByRole("dialog", { name: "Quit Canopy?" });

/** Presses Quit in a window with a live shell, and answers its question. */
export async function quitCanopy(page) {
  await page
    .locator("footer")
    .getByRole("button", { name: "Quit", exact: true })
    .click();
  await quitQuestion(page).getByRole("button", { name: "Quit" }).click();
}
