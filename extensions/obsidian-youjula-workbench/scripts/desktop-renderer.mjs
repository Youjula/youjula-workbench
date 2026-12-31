import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";

// The desktop plugin has no use for React's script loader. Remove it before
// bundling, without modifying the installed package or the browser demo.
// Re-audit these paths on every renderer upgrade, including its license.
const version = "19.2.4";
const digest = "764ffa6adc2c9b02b4dc00f4a58ef13d050e7825898bd9e5dc808d3a3f9d4bb9";
const blocked = 'throw Error("Youjula Workbench does not render scripts");';

export function restrictDesktopRenderer(source, installedVersion) {
  if (installedVersion !== version || createHash("sha256").update(source).digest("hex") !== digest) {
    throw Error("Unexpected React DOM client. Review desktop script handling before updating the renderer.");
  }
  // Only edit the pinned, unminified source. Every span must be inside its
  // named top-level function. Keep the original header and all other code.
  function editBody(name, transform) {
    const start = source.indexOf("function " + name + "(");
    const open = source.indexOf("{", start);
    const end = source.indexOf("\n}", open);
    if (start < 0 || open < 0 || end < 0) throw Error("Missing React DOM function " + name);
    const body = source.slice(open + 1, end);
    const next = transform(body);
    if (body === next) throw Error("Unexpected React DOM body " + name);
    source = source.slice(0, open + 1) + next + source.slice(end);
  }

  // Do not forward these resource hints to a previous dispatcher either.
  for (const name of ["preinitScript", "preinitModuleScript", "preloadModule"]) {
    editBody(name, () => "");
  }
  editBody("preload", body => '\n  if (String(as).toLowerCase() === "script") return;' + body);

  // Reject HTML and SVG script hosts before mount or update. Resource
  // hoisting is a separate path from creating an ordinary host element.
  editBody("beginWork", body => '\n  rejectScriptHost(workInProgress.type, workInProgress.pendingProps);' + body);
  for (const name of ["completeWork", "getResource", "acquireResource"]) {
    editBody(name, body => body.replace(/case "script":[\s\S]*?(?=\n +(?:case |default:))/, 'case "script": ' + blocked));
  }

  return source + '\n' + rejectScriptHost.toString() + '\n';
}

function rejectScriptHost(type, props) {
  if (typeof type !== "string") return;
  const tag = type.toLowerCase();
  if (tag === "script") throw Error("Youjula Workbench does not render scripts");
  if (tag !== "link" || !props) return;
  const rel = String(props.rel).toLowerCase().split(/\s+/);
  if (rel.includes("modulepreload") || (rel.includes("preload") && String(props.as).toLowerCase() === "script")) {
    throw Error("Youjula Workbench does not preload scripts");
  }
}

export const desktopRenderer = {
  name: "desktop-renderer",
  setup(build) {
    let loaded = false;
    build.onLoad({ filter: /[\\/]react-dom[\\/]cjs[\\/]react-dom-client\.production\.js$/ }, async ({ path }) => {
      const pkg = JSON.parse(await readFile(resolve(dirname(path), "../package.json"), "utf8"));
      const contents = restrictDesktopRenderer(await readFile(path, "utf8"), pkg.version);
      loaded = true;
      return { contents, loader: "js" };
    });
    build.onEnd(() => {
      if (!loaded) throw Error("Production build did not load the restricted React DOM client");
    });
  },
};
