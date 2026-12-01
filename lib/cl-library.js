(function (global) {
  const req = (path, name) => (typeof require === "function" ? require(path) : global[name]);
  const GhLibrary = req("./gh-library.js", "GhLibrary");

  /** Manually created Custom LUs, one JSON file each, in the same data repo as Quick Reports.
   *  Created once; since 2026-12-01 a saved LU can also be edited and saved again (update keeps its id). */
  function createClLibrary({ token, repo, fetchImpl }) {
    const ghRepo = GhLibrary.createGhRepo({ token, repo, fetchImpl, conflictMessage: "This Custom LU is already in the library." });
    const ownPrefix = (login) => `custom-lus/${login}/`;

    function ownFiles(entries, login) {
      const prefix = ownPrefix(login);
      return entries
        .filter((e) => e.path.startsWith(prefix) && /^[^/]+\.json$/.test(e.path.slice(prefix.length)))
        .map((e) => ({ id: e.path.slice(prefix.length, -".json".length), sha: e.sha }));
    }

    const toFile = (lu) => ({
      name: lu.name,
      prompt: lu.prompt,
      attributes: lu.attributes.map(({ name, prompt, type, length }) => (type === "STRING" ? { name, prompt, type, length } : { name, prompt, type }))
    });

    async function list(login) {
      const files = ownFiles(await ghRepo.treeEntries(), login);
      const lus = await Promise.all(files.map(async (f) => {
        const data = JSON.parse(await ghRepo.readBlob(f.sha));
        return { id: f.id, name: data.name, prompt: data.prompt, attributes: data.attributes || [] };
      }));
      return lus.sort((a, b) => String(a.name).localeCompare(String(b.name)));
    }

    async function create(login, lu) {
      const existing = await list(login);
      const target = lu.name.toLowerCase();
      if (existing.some((x) => String(x.name).toLowerCase() === target)) {
        throw Object.assign(new Error(`"${lu.name}" is already in the library — library LUs are saved once and not changed.`), { code: "EXISTS" });
      }
      const taken = new Set(existing.map((x) => x.id));
      const base = GhLibrary.slugify(lu.name, "lu");
      let id = base;
      for (let n = 2; taken.has(id); n++) id = `${base}-${n}`;
      const file = toFile(lu);
      await ghRepo.putFile(`${ownPrefix(login)}${id}.json`, JSON.stringify(file, null, 2), undefined, `add Custom LU: ${lu.name}`);
      return { id, ...file };
    }

    /** Overwrites my library file `id` with the edited LU (name may change; the file id stays). */
    async function update(login, id, lu) {
      const files = ownFiles(await ghRepo.treeEntries(), login);
      const current = files.find((f) => f.id === id);
      if (!current) throw new Error(`The library LU "${id}" no longer exists — it may have been deleted or belong to another GitHub user.`);
      const others = (await list(login)).filter((x) => x.id !== id);
      const target = lu.name.toLowerCase();
      if (others.some((x) => String(x.name).toLowerCase() === target)) {
        throw Object.assign(new Error(`"${lu.name}" is already in the library under another entry.`), { code: "EXISTS" });
      }
      const file = toFile(lu);
      await ghRepo.putFile(`${ownPrefix(login)}${id}.json`, JSON.stringify(file, null, 2), current.sha, `update Custom LU: ${lu.name}`);
      return { id, ...file };
    }

    /** Deletes my library file `id` from GitHub (the deployed LU in IFS is not touched). */
    async function remove(login, id) {
      const current = ownFiles(await ghRepo.treeEntries(), login).find((f) => f.id === id);
      if (!current) throw new Error(`The library LU "${id}" no longer exists — it may already be deleted or belong to another GitHub user.`);
      await ghRepo.deleteFile(`${ownPrefix(login)}${id}.json`, current.sha, `delete Custom LU: ${id}`);
    }

    return { list, create, update, remove };
  }

  const api = { createClLibrary };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (typeof global !== "undefined") global.ClLibrary = api;
})(typeof window !== "undefined" ? window : globalThis);
