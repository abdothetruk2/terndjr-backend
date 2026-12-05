// Creates a backend plugin to start from:
//   npm run plugin:new -- my-plugin            -> plugins/my-plugin/ (plugin.json + index.js)
//   npm run plugin:new -- my-plugin --single   -> plugins/my-plugin.js (one file)
// Restart the backend (npm run dev does it by itself), then turn it on in Admin > Plugins.
const fs = require("fs");
const path = require("path");

const args = process.argv.slice(2);
const name = args.find((a) => !a.startsWith("--"));
const single = args.includes("--single");
if (!name || !/^[a-z0-9][a-z0-9-]{0,48}$/.test(name)) {
  console.error("Usage: npm run plugin:new -- <name> [--single]   (lowercase letters, digits, hyphens)");
  process.exit(1);
}
const dir = path.join(__dirname, "..", "plugins");
const target = single ? path.join(dir, `${name}.js`) : path.join(dir, name);
if (fs.existsSync(target) || fs.existsSync(path.join(dir, single ? name : `${name}.js`))) {
  console.error(`A plugin called "${name}" already exists.`);
  process.exit(1);
}
const title = name.split("-").map((w) => w[0].toUpperCase() + w.slice(1)).join(" ");
const body = `  register(api) {
    // Public route: GET /api/plugins/${name}/hello
    api.router.get("/hello", (req, res) => res.json({ message: api.settings.message }));

    // Admin-only route: GET /api/admin/plugins/${name}/api/info
    api.adminRouter.get("/info", async (req, res) => {
      res.json({ runs: await api.store.get("runs", 0) });
    });

    // After something happened: order:created, product:created, product:updated,
    // product:deleted, products:bulk, settings:updated, import:finished
    api.on("order:created", ({ order }) => api.log("new order", String(order._id)));

    // Before something happens: change it or stop it
    // api.hook("order:beforeCreate", (order) => {
    //   if (order.total > 5000) throw api.error(400, "Please contact us for orders above $5000.");
    // });

    // Every hour
    api.schedule("1h", async () => {
      await api.store.set("runs", (await api.store.get("runs", 0)) + 1);
    });
  },`;
const manifest = {
  name,
  title,
  version: "1.0.0",
  description: "What it does, in one sentence.",
  author: "",
  enabledByDefault: false,
  settings: [{ key: "message", label: "Message", type: "text", default: "Hello" }],
};

if (single) {
  const fields = JSON.stringify(manifest, null, 2).slice(1, -2).replace(/^ {2}"(\w+)":/gm, "  $1:");
  fs.writeFileSync(target, `// ${title} — trend gr plugin. Guide: PLUGINS.md\nmodule.exports = {${fields},\n\n${body}\n};\n`);
} else {
  fs.mkdirSync(target, { recursive: true });
  fs.writeFileSync(path.join(target, "plugin.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  fs.writeFileSync(path.join(target, "index.js"), `// ${title} — trend gr plugin. Guide: PLUGINS.md\nmodule.exports = {\n${body}\n};\n`);
}
console.log(`Created ${path.relative(process.cwd(), target)}`);
console.log("Next: restart the backend, then turn it on in Admin > Plugins.");
console.log(`React part (optional): in the frontend folder run  npm run plugin:new -- ${name}`);
