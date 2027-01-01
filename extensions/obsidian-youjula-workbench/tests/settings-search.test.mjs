import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { bundleForTests } from "./lib/bundle-for-tests.mjs";

let bundle;
before(async () => {
  bundle = await bundleForTests("yj-settings-", {
    settings: `
      export { Setting } from "obsidian";
      export { YoujulaWorkbenchSettingTab } from "./src/app/settings-tab.ts";
      export { DEFAULT_SETTINGS, setUiLanguage } from "./src/shared/index.ts";
    `,
  });
});
after(() => bundle?.cleanup());

function setup(t) {
  const { DEFAULT_SETTINGS, setUiLanguage, YoujulaWorkbenchSettingTab } = bundle.mods.settings;
  setUiLanguage("zh");
  const plugin = {
    settings: { ...DEFAULT_SETTINGS, language: "zh" },
    manifest: { id: "youjula-workbench" },
    register: cleanup => t.after(cleanup),
    async updateSettings(next) {
      this.settings = next;
      setUiLanguage(next.language === "en" ? "en" : "zh");
    },
  };
  const app = { vault: { configDir: ".custom-dir" } };
  const tab = new YoujulaWorkbenchSettingTab(app, plugin);
  tab.app = app;
  return { plugin, tab };
}

function controls() {
  const rows = [];
  const methods = {
    setName(name) { this.name = name; rows.push(this); return this; },
    setDesc(desc) { this.desc = desc; return this; },
    setHeading() { this.heading = true; return this; },
  };
  for (const type of ["Text", "Dropdown", "Toggle", "Slider", "ExtraButton"]) {
    methods["add" + type] = function (render) {
      const ctrl = {
        setValue(value) { this.value = value; return this; },
        onChange(fn) { this.change = fn; return this; },
        onClick(fn) { this.click = fn; return this; },
        addOption() { return this; },
        setPlaceholder() { return this; },
        setIcon() { return this; },
        setLimits() { return this; },
        setTooltip() { return this; },
        setDynamicTooltip() { return this; },
      };
      this[type] = ctrl;
      render(ctrl);
      return this;
    };
  }
  return { methods, rows };
}

test("declarative settings index both languages without writing or exposing stored values", async t => {
  const { plugin, tab } = setup(t);
  const { setUiLanguage, DEFAULT_SETTINGS } = bundle.mods.settings;
  plugin.settings.notesRootDir = "Private notes path";
  plugin.settings.ai = { marker: "Private AI configuration" };
  const definitions = tab.getSettingDefinitions();
  const rows = definitions.flatMap(item => item.items ?? [item]);
  assert.equal(rows.length, 10);
  assert.equal(rows.filter(row => row.render).length, 8);
  assert.ok(rows[1].aliases.includes("画布") && rows[1].aliases.includes("Canvas"));
  assert.match(rows[4].desc, /\.custom-dir\/plugins\/youjula-workbench\/state\.json/);
  assert.doesNotMatch(JSON.stringify(definitions), /Private/);

  let updates = 0;
  tab.update = () => { updates++; };
  const { methods } = controls();
  const settings = rows.map(row => {
    const setting = Object.create(methods);
    row.render?.(setting);
    return setting;
  });
  await settings[0].Dropdown.change("en");
  assert.equal(updates, 1);
  assert.equal(tab.getSettingDefinitions()[1].items[0].name, "Board notes folder");
  await settings[1].Text.change(" ///Board//Notes/ ");
  await settings[2].Text.change(" ");
  await settings[3].Text.change("Media\\Images");
  await settings[5].Slider.change(420);
  assert.equal(plugin.settings.accentHue, 360);
  await settings[5].ExtraButton.click();
  assert.equal(updates, 2);
  await settings[6].Toggle.change(false);
  await settings[7].Dropdown.change("banner");
  await settings[8].Dropdown.change("masonry");
  assert.equal(plugin.settings.language, "en");
  assert.equal(plugin.settings.notesRootDir, "Board/Notes");
  assert.equal(plugin.settings.dailyNotesDir, DEFAULT_SETTINGS.dailyNotesDir);
  assert.equal(plugin.settings.attachmentsDir, "Media/Images");
  assert.equal(plugin.settings.accentHue, DEFAULT_SETTINGS.accentHue);
  assert.equal(plugin.settings.signatureGradient, false);
  assert.equal(plugin.settings.timelineHeaderStyle, "banner");
  assert.equal(plugin.settings.timelineDefaultView, "masonry");
  assert.equal(plugin.settings.ai.marker, "Private AI configuration");
  setUiLanguage("zh");
  assert.equal(updates, 3);
});

test("legacy display renders matching controls and follows the current language", async t => {
  const { plugin, tab } = setup(t);
  const { Setting } = bundle.mods.settings;
  const { methods, rows } = controls();
  Object.assign(Setting.prototype, methods);
  t.after(() => { for (const name of Object.keys(methods)) delete Setting.prototype[name]; });
  tab.containerEl = { isConnected: true, empty() { rows.length = 0; } };
  tab.display();
  assert.equal(rows.filter(row => row.heading).length, 3);
  assert.equal(rows.length, 13);
  assert.equal(rows[2].name, "画板笔记根目录");
  await rows[0].Dropdown.change("en");
  assert.equal(rows.length, 13);
  assert.equal(rows[2].name, "Board notes folder");
  await rows[2].Text.change(" //Archive// ");
  assert.equal(plugin.settings.notesRootDir, "Archive");
});
