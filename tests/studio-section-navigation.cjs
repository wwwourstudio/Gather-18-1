// Navigate the public, native disclosure instead of targeting a folded descendant.
// No forced clicks, direct DOM state edits or bypass of role visibility.
async function openStudioSection(page, panel, section) {
  const target = page.locator(`#side .panel[data-panel="${panel}"]:visible details[data-sec="${section}"]`);
  await target.waitFor({ state: 'visible' });
  if (!(await target.evaluate(el => el.open))) {
    await target.locator(':scope > summary').click();
  }
  await page.waitForFunction(({ panel, section }) => {
    const el = document.querySelector(`#side .panel[data-panel="${panel}"]:not([hidden]) details[data-sec="${section}"]`);
    return el && el.open && !el.hidden && !el.classList.contains('animating');
  }, { panel, section });
}
module.exports = { openStudioSection };
