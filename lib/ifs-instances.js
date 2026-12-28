(function (global) {
  const CredentialCrypto = typeof require === "function" ? require("./credential-crypto.js") : global.CredentialCrypto;

  const IFS_INSTANCES_KEY = "ifsInstances";
  const CRED_SALT_KEY = "credentialSalt";
  const CRED_VERIFIER_KEY = "credentialVerifier";
  const SESSION_KEY_STORAGE = "credentialSessionKey";

  /** One OAuth token request against an instance's token endpoint — shared by the normal token
   *  path and the connection check run before an instance is saved. Values are trimmed here, not
   *  just on save: a space or line break pasted along with one makes IAM answer
   *  "unauthorized_client", and instances saved before trimming existed would otherwise keep
   *  failing until re-entered. (IFS Buddy trims these too.) */
  /** The extension's fetch carries `Origin: chrome-extension://<id>`. Newer IFS IAM (Keycloak)
   *  setups answer that with 403 {"error":"Invalid origin"} on the token endpoint, while server
   *  side clients (no Origin header) work. So drop the Origin header on token requests with a
   *  scoped declarativeNetRequest rule (only extension-initiated requests to this exact URL). */
  async function ensureNoOriginRule(url) {
    try {
      const dnr = global.chrome && global.chrome.declarativeNetRequest;
      if (!dnr || !dnr.updateSessionRules || !global.chrome.runtime || !global.chrome.runtime.id) return;
      const u = new URL(url);
      let id = 7000;
      for (const ch of u.origin + u.pathname) id = (id * 31 + ch.charCodeAt(0)) % 900000;
      id += 7000;
      await dnr.updateSessionRules({
        removeRuleIds: [id],
        addRules: [{
          id, priority: 1,
          action: { type: "modifyHeaders", requestHeaders: [{ header: "Origin", operation: "remove" }] },
          condition: {
            urlFilter: "|" + u.origin + u.pathname,
            initiatorDomains: [global.chrome.runtime.id],
            resourceTypes: ["xmlhttprequest"],
            requestMethods: ["post"]
          }
        }]
      });
    } catch { /* best effort: without the rule the plain request is still tried */ }
  }

  async function requestIfsToken({ authMethod, tokenEndpoint, clientId }, secret, fetchImpl) {
    const clean = (v) => (typeof v === "string" ? v.trim() : v);
    const params = new URLSearchParams();
    params.set("client_id", clean(clientId));
    if (authMethod === "client_credentials") {
      params.set("grant_type", "client_credentials");
      params.set("client_secret", clean(secret.clientSecret));
    } else {
      params.set("grant_type", "password");
      if (secret.clientSecret) params.set("client_secret", clean(secret.clientSecret));
      params.set("username", secret.username);
      params.set("password", secret.password);
    }

    const doFetch = fetchImpl || fetch;
    if (!fetchImpl) await ensureNoOriginRule(clean(tokenEndpoint));
    const res = await doFetch(clean(tokenEndpoint), {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: params.toString()
    });
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      throw new Error(`IFS token request failed (${res.status})${text ? ": " + text : ""}`);
    }
    const data = await res.json();
    if (!data.access_token || !data.expires_in) {
      throw new Error("IFS token response was missing access_token or expires_in.");
    }
    return { token: data.access_token, expiresIn: data.expires_in };
  }

  /** The one spelling of an instance key: the origin, no trailing slash — what the recorder
   *  derives from recorded calls and what every `baseUrl + path` concatenation expects. */
  function normalizeBaseUrl(url) {
    return new URL(String(url).trim()).origin;
  }

  function findInstanceForHost(instances, hostname) {
    return (instances || []).find((i) => {
      try { return new URL(i.baseUrl).hostname === hostname; } catch { return false; }
    });
  }

  function createIfsInstanceStore(storage) {
    let cachedMasterKey = null;
    const ifsTokenCache = {}; // baseUrl -> { token, expiresAt }

    async function getSessionKey() {
      if (cachedMasterKey) return cachedMasterKey;
      const { [SESSION_KEY_STORAGE]: exported } = await storage.session.get(SESSION_KEY_STORAGE);
      if (exported) {
        cachedMasterKey = await CredentialCrypto.importKeyRaw(exported);
        return cachedMasterKey;
      }
      return null;
    }

    async function setSessionKey(key) {
      cachedMasterKey = key;
      const exported = await CredentialCrypto.exportKeyRaw(key);
      await storage.session.set({ [SESSION_KEY_STORAGE]: exported });
    }

    async function hasMasterPasswordBeenSet() {
      const { [CRED_SALT_KEY]: salt } = await storage.local.get(CRED_SALT_KEY);
      return !!salt;
    }

    async function ensureMasterKey(promptFn) {
      const existing = await getSessionKey();
      if (existing) return existing;

      const isFirstTime = !(await hasMasterPasswordBeenSet());
      let errorMessage;
      while (true) {
        const password = await promptFn(isFirstTime, errorMessage);
        if (password == null) {
          const err = new Error(errorMessage
            ? "Incorrect master password."
            : "Master password needed to unlock your saved IFS credentials — enter it in the Unlock field.");
          err.code = "MASTER_PASSWORD_REQUIRED";
          throw err;
        }

        if (isFirstTime) {
          const salt = CredentialCrypto.generateSalt();
          const key = await CredentialCrypto.deriveKey(password, salt);
          const verifier = await CredentialCrypto.makeVerifier(key);
          await storage.local.set({ [CRED_SALT_KEY]: salt, [CRED_VERIFIER_KEY]: verifier });
          await setSessionKey(key);
          return key;
        }

        const { [CRED_SALT_KEY]: salt, [CRED_VERIFIER_KEY]: verifier } = await storage.local.get([CRED_SALT_KEY, CRED_VERIFIER_KEY]);
        const key = await CredentialCrypto.deriveKey(password, salt);
        const ok = await CredentialCrypto.checkVerifier(key, verifier);
        if (ok) {
          await setSessionKey(key);
          return key;
        }
        errorMessage = "Incorrect master password, try again.";
      }
    }

    /** Reads the instance map, rewriting legacy keys (e.g. a trailing slash) to the canonical
     *  form once. A legacy key never overwrites an entry already stored canonically. */
    async function readInstances() {
      const { [IFS_INSTANCES_KEY]: stored = {} } = await storage.local.get(IFS_INSTANCES_KEY);
      const instances = {};
      let migrated = false;
      for (const [key, value] of Object.entries(stored)) {
        let canonical = key;
        try { canonical = normalizeBaseUrl(key); } catch { /* keep unparseable keys as-is */ }
        if (canonical !== key) migrated = true;
        if (!(canonical in instances) || canonical === key) instances[canonical] = value;
      }
      if (migrated) await storage.local.set({ [IFS_INSTANCES_KEY]: instances });
      return instances;
    }

    async function listInstances() {
      const instances = await readInstances();
      return Object.entries(instances).map(([baseUrl, instance]) => ({ baseUrl, ...instance }));
    }

    async function getInstance(baseUrl) {
      const key = normalizeBaseUrl(baseUrl);
      const instance = (await readInstances())[key];
      return instance ? { baseUrl: key, ...instance } : null;
    }

    async function saveInstance(baseUrl, fields, masterKey, options = {}) {
      const key = normalizeBaseUrl(baseUrl);
      const { name, authMethod, tokenEndpoint, clientId, secretPayload } = fields;
      try {
        await requestIfsToken({ authMethod, tokenEndpoint, clientId }, secretPayload, options.fetchImpl);
      } catch (e) {
        throw new Error(`Connection check failed, instance not saved — ${e.message}`);
      }
      const clean = (v) => (typeof v === "string" ? v.trim() : v);
      const encryptedSecret = await CredentialCrypto.encryptText(masterKey, JSON.stringify(secretPayload));
      const instances = await readInstances();
      instances[key] = {
        name: clean(name) || new URL(key).hostname,
        authMethod, tokenEndpoint: clean(tokenEndpoint), clientId: clean(clientId), encryptedSecret
      };
      await storage.local.set({ [IFS_INSTANCES_KEY]: instances });
      delete ifsTokenCache[key]; // a re-saved instance must not keep using the old credentials' token
      return key;
    }

    /** Edits a saved instance. An empty secret keeps the saved one (decrypted with masterKey to re-check
     *  the connection); a changed base URL moves the entry to the new key. Nothing is written unless the
     *  connection check passes. */
    async function updateInstance(oldBaseUrl, newBaseUrl, fields, masterKey, options = {}) {
      const oldKey = normalizeBaseUrl(oldBaseUrl);
      const newKey = normalizeBaseUrl(newBaseUrl);
      const instances = await readInstances();
      const existing = instances[oldKey];
      if (!existing) throw new Error(`No stored IFS instance for ${oldKey}.`);
      if (newKey !== oldKey && instances[newKey]) throw new Error(`An instance for ${newKey} already exists.`);
      const clean = (v) => (typeof v === "string" ? v.trim() : v);
      const { name, tokenEndpoint, clientId, secretPayload } = fields;
      const newSecret = clean(secretPayload && secretPayload.clientSecret);
      let payload;
      let encryptedSecret;
      if (newSecret) {
        payload = { clientSecret: newSecret };
        encryptedSecret = await CredentialCrypto.encryptText(masterKey, JSON.stringify(payload));
      } else {
        if (!existing.encryptedSecret) throw new Error("The saved secret was cleared by a master password reset — enter the client secret again.");
        payload = JSON.parse(await CredentialCrypto.decryptText(masterKey, existing.encryptedSecret));
        encryptedSecret = existing.encryptedSecret;
      }
      const authMethod = existing.authMethod || "client_credentials";
      try {
        await requestIfsToken({ authMethod, tokenEndpoint, clientId }, payload, options.fetchImpl);
      } catch (e) {
        throw new Error(`Connection check failed, changes not saved — ${e.message}`);
      }
      delete instances[oldKey];
      instances[newKey] = {
        ...existing,
        name: clean(name) || new URL(newKey).hostname,
        authMethod, tokenEndpoint: clean(tokenEndpoint), clientId: clean(clientId), encryptedSecret
      };
      await storage.local.set({ [IFS_INSTANCES_KEY]: instances });
      delete ifsTokenCache[oldKey];
      delete ifsTokenCache[newKey];
      return newKey;
    }

    async function renameInstance(baseUrl, name) {
      const clean = typeof name === "string" ? name.trim() : "";
      if (!clean) throw new Error("Name can't be empty.");
      const key = normalizeBaseUrl(baseUrl);
      const instances = await readInstances();
      if (!instances[key]) throw new Error(`No stored IFS instance for ${key}.`);
      instances[key] = { ...instances[key], name: clean };
      await storage.local.set({ [IFS_INSTANCES_KEY]: instances });
    }

    async function deleteInstance(baseUrl) {
      const key = normalizeBaseUrl(baseUrl);
      const instances = await readInstances();
      delete instances[key];
      await storage.local.set({ [IFS_INSTANCES_KEY]: instances });
      delete ifsTokenCache[key];
    }

    async function getDecryptedSecret(baseUrl, masterKey) {
      const instance = await getInstance(baseUrl);
      if (!instance) throw new Error(`No stored IFS credentials for ${normalizeBaseUrl(baseUrl)}.`);
      if (!instance.encryptedSecret) throw new Error(`The saved secret of ${instance.name || normalizeBaseUrl(baseUrl)} was cleared by a master password reset — add the installation again in Settings.`);
      const json = await CredentialCrypto.decryptText(masterKey, instance.encryptedSecret);
      return { instance, secret: JSON.parse(json) };
    }

    async function getIfsAuthToken(baseUrl, masterKey, fetchImpl) {
      const key = normalizeBaseUrl(baseUrl);
      const cached = ifsTokenCache[key];
      if (cached && cached.expiresAt > Date.now()) return cached.token;

      const via = await getInstance(key);
      if (via && via.mode === "flow") throw Object.assign(new Error(`${via.name || key} is connected via the Flow endpoint. This function is not available through Flow yet, and Buddy does not call IFS directly for this instance.`), { code: "NOT_VIA_FLOW" });
      const { instance, secret } = await getDecryptedSecret(key, masterKey);
      const { token, expiresIn } = await requestIfsToken(instance, secret, fetchImpl);
      ifsTokenCache[key] = { token, expiresAt: Date.now() + (expiresIn - 60) * 1000 };
      return token;
    }

    function clearIfsAuthToken(baseUrl) {
      delete ifsTokenCache[normalizeBaseUrl(baseUrl)];
    }

    /** Forgotten master password: clears the password check and the secrets only it could decrypt (the
     *  installation list stays; each installation's secret has to be entered again). Nothing else is touched. */
    async function resetMasterPassword() {
      await storage.local.remove([CRED_SALT_KEY, CRED_VERIFIER_KEY]);
      await storage.session.remove(SESSION_KEY_STORAGE);
      cachedMasterKey = null;
      const instances = await readInstances();
      for (const key of Object.keys(instances)) {
        const { encryptedSecret, flowProxyKey, ...rest } = instances[key];
        instances[key] = { ...rest, secretReset: true };
        delete ifsTokenCache[key];
      }
      await storage.local.set({ [IFS_INSTANCES_KEY]: instances });
    }

    async function getLockStatus() {
      return { passwordSet: await hasMasterPasswordBeenSet(), unlocked: !!(await getSessionKey()) };
    }

    /** An instance that is reached only through the Flow endpoint: no IFS credentials are stored for it. */
    async function saveFlowInstance(baseUrl, name) {
      const key = normalizeBaseUrl(baseUrl);
      const instances = await readInstances();
      if (instances[key]) throw new Error(`An instance for ${key} already exists. Switch its connection instead.`);
      instances[key] = { name: (typeof name === "string" && name.trim()) || new URL(key).hostname, mode: "flow" };
      await storage.local.set({ [IFS_INSTANCES_KEY]: instances });
      return key;
    }

    /** The connection of an instance: "direct" (own IFS credentials) or "flow" (endpoint + access key; the key is encrypted). */
    async function setConnection(baseUrl, { mode, flowProxy, apiKey }, masterKey) {
      const key = normalizeBaseUrl(baseUrl);
      const instances = await readInstances();
      const existing = instances[key];
      if (!existing) throw new Error(`No stored IFS instance for ${key}.`);
      if (mode !== "direct" && mode !== "flow") throw new Error("Connection must be direct or flow.");
      if (mode === "direct" && !existing.encryptedSecret) throw new Error("This instance has no saved IFS credentials, so it can only be used via the Flow endpoint.");
      const next = { ...existing, mode };
      if (flowProxy) next.flowProxy = { ...(existing.flowProxy || {}), ...flowProxy };
      if (apiKey) next.flowProxyKey = await CredentialCrypto.encryptText(masterKey, JSON.stringify({ apiKey }));
      instances[key] = next;
      await storage.local.set({ [IFS_INSTANCES_KEY]: instances });
      delete ifsTokenCache[key];
    }

    async function getFlowProxy(baseUrl, masterKey) {
      const instance = await getInstance(baseUrl);
      if (!instance || !instance.flowProxy || !instance.flowProxy.url) throw new Error("No Flow endpoint is set for this instance yet.");
      if (!instance.flowProxyKey) throw new Error("The access key for the Flow endpoint is not saved yet.");
      const { apiKey } = JSON.parse(await CredentialCrypto.decryptText(masterKey, instance.flowProxyKey));
      return { url: instance.flowProxy.url, apiKey, ...instance.flowProxy };
    }

    return { ensureMasterKey, resetMasterPassword, getLockStatus, listInstances, getInstance, saveInstance, saveFlowInstance, setConnection, getFlowProxy, updateInstance, renameInstance, deleteInstance, getIfsAuthToken, clearIfsAuthToken };
  }

  /** Adapts a single already-known password into the promptFn shape `ensureMasterKey` expects,
   *  without its interactive retry loop ever spinning: the password is offered exactly once: a
   *  wrong password on that first attempt makes every later call return null, so the loop's own
   *  `if (password == null) throw ...` ends it on the very next iteration instead of re-offering
   *  the same wrong password forever. */
  function createOneShotPrompt(password) {
    let offered = false;
    return async () => {
      if (offered) return null;
      offered = true;
      // An empty field is "no password given", never a password — otherwise a first-time setup
      // would silently set the master password to "".
      return password ? password : null;
    };
  }

  const api = { createIfsInstanceStore, createOneShotPrompt, requestIfsToken, normalizeBaseUrl, findInstanceForHost };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
  if (typeof global !== "undefined") {
    global.IfsInstances = api;
  }
})(typeof window !== "undefined" ? window : globalThis);
