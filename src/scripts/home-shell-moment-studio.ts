import type { MomentEditableEntry } from "./home-shell-moment";

interface AuthStatusResponse {
  configured: boolean;
  canBindWithSecret: boolean;
  hasPasskey: boolean;
  authenticated: boolean;
  csrfToken: string | null;
  passkeys: Array<{
    credentialId: string;
    label: string;
    createdAt: number;
    lastUsedAt: number;
  }>;
  apiTokens?: Array<{
    id: string;
    label: string;
    createdAt: number;
    lastUsedAt: number;
  }>;
}

interface InspectPhotoResponse {
  suggestedTitle: string;
  takenAt: string;
  device: string;
  lens: string;
  iso: string;
  focalLength: string;
  ev: string;
  aperture: string;
  shutter: string;
  dimensions: string;
  megapixels: string;
  format: string;
  fileSize: string;
  colorSpace: string;
  hasGps: boolean;
  coordinates: string;
  altitude: string;
  hasEmbeddedLiveVideo?: boolean;
}

const STUDIO_DIALOG_ID = "moment-studio-dialog";
const MOMENT_SHORTCUT_NAME = "Moment Upload";
// Official iCloud share link for the generic, secret-free Apple-signed
// `Moment Upload.shortcut`. Apple's `shortcuts://import-shortcut` URL scheme
// rejects non-iCloud hosts ("The shortcut URL provided was invalid."), whereas
// the official iCloud Universal Link opens the native Shortcuts import sheet
// directly in one tap on iOS/iPadOS/macOS.
const MOMENT_SHORTCUT_ICLOUD_URL =
  "https://www.icloud.com/shortcuts/04c556064d144840b174cb5097e393bf";

function base64UrlToUint8Array(base64Url: string): Uint8Array<ArrayBuffer> {
  const padded = base64Url
    .replace(/-/g, "+")
    .replace(/_/g, "/")
    .padEnd(Math.ceil(base64Url.length / 4) * 4, "=");
  const binary = window.atob(padded);
  const buffer = new ArrayBuffer(binary.length);
  const bytes = new Uint8Array(buffer);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function arrayBufferToBase64Url(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = "";
  for (let i = 0; i < bytes.byteLength; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return window
    .btoa(binary)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

function isStudioHash(hash = window.location.hash): boolean {
  const normalized = hash.trim().toLowerCase();
  return normalized === "#upload" || normalized === "#studio";
}

function clearStudioHash() {
  if (!isStudioHash()) return;
  const cleanUrl = `${window.location.pathname}${window.location.search}`;
  window.history.replaceState(window.history.state, "", cleanUrl);
}

/**
 * If a raw `.heic` / `.heif` file was picked from the Files app on iOS/macOS
 * Safari, convert pixels via WebKit's native decoder to a high-quality JPEG so
 * the Linux server's prebuilt `sharp` can always decode it reliably.
 */
async function normalizeSelectedImageFile(file: File): Promise<{
  uploadFile: File;
  originalFormatOverride?: string;
}> {
  const lowerName = file.name.toLowerCase();
  const isHeif =
    lowerName.endsWith(".heic") ||
    lowerName.endsWith(".heif") ||
    file.type === "image/heic" ||
    file.type === "image/heif";

  if (!isHeif || typeof window.createImageBitmap !== "function") {
    return { uploadFile: file };
  }

  try {
    const bitmap = await window.createImageBitmap(file);
    const canvas = document.createElement("canvas");
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      bitmap.close();
      return { uploadFile: file };
    }
    ctx.drawImage(bitmap, 0, 0);
    bitmap.close();

    const blob = await new Promise<Blob | null>((resolveBlob) =>
      canvas.toBlob(resolveBlob, "image/jpeg", 0.94),
    );
    if (!blob) return { uploadFile: file };

    const convertedName = file.name.replace(/\.(?:heic|heif)$/i, ".jpg");
    return {
      uploadFile: new File([blob], convertedName, { type: "image/jpeg" }),
      originalFormatOverride: "HEIF",
    };
  } catch {
    return { uploadFile: file };
  }
}

function isVideoFile(file: File): boolean {
  const lower = file.name.toLowerCase();
  return (
    file.type.startsWith("video/") ||
    lower.endsWith(".mov") ||
    lower.endsWith(".mp4") ||
    lower.endsWith(".m4v")
  );
}

function formatByteLabel(bytes: number): string {
  if (bytes >= 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

function toDateTimeLocalValue(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  const match = trimmed.match(
    /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})(?::(\d{2}))?/,
  );
  if (!match) return "";
  const [, datePart, hmPart, secPart = "00"] = match;
  return `${datePart}T${hmPart}:${secPart}`;
}

function fromDateTimeLocalValue(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) return "";
  return trimmed.replace("T", " ");
}

/**
 * Extract a full-resolution JPEG cover frame directly from a `.mov` / `.mp4`
 * clip using the browser's native video decoder (zero server-side ffmpeg).
 */
async function extractPosterFrameFromVideo(videoFile: File): Promise<File> {
  const url = URL.createObjectURL(videoFile);
  const video = document.createElement("video");
  video.muted = true;
  video.playsInline = true;
  video.preload = "auto";
  video.src = url;

  try {
    await new Promise<void>((resolve, reject) => {
      const timeout = window.setTimeout(
        () => reject(new Error("Video frame decode timed out.")),
        8000,
      );
      const done = () => {
        window.clearTimeout(timeout);
        resolve();
      };
      video.addEventListener("loadeddata", done, { once: true });
      video.addEventListener(
        "error",
        () => {
          window.clearTimeout(timeout);
          reject(
            new Error(
              "This browser cannot decode that video codec for cover extraction. Please select a still photo alongside the video.",
            ),
          );
        },
        { once: true },
      );
      video.load();
    });

    const targetTime =
      Number.isFinite(video.duration) && video.duration > 0.25
        ? Math.min(0.12, video.duration / 4)
        : 0;
    if (targetTime > 0) {
      await new Promise<void>((resolve) => {
        const timeout = window.setTimeout(resolve, 1200);
        video.addEventListener(
          "seeked",
          () => {
            window.clearTimeout(timeout);
            resolve();
          },
          { once: true },
        );
        try {
          video.currentTime = targetTime;
        } catch {
          window.clearTimeout(timeout);
          resolve();
        }
      });
    }

    const width = video.videoWidth;
    const height = video.videoHeight;
    if (!width || !height) {
      throw new Error("Could not read video dimensions for cover image.");
    }

    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      throw new Error("Canvas context unavailable.");
    }
    ctx.drawImage(video, 0, 0, width, height);

    const blob = await new Promise<Blob | null>((resolveBlob) =>
      canvas.toBlob(resolveBlob, "image/jpeg", 0.94),
    );
    if (!blob) {
      throw new Error("Failed to encode video cover frame.");
    }

    const coverName = videoFile.name.replace(/\.[^.]+$/, "") + ".jpg";
    return new File([blob], coverName, { type: "image/jpeg" });
  } finally {
    video.pause();
    video.removeAttribute("src");
    video.load();
    URL.revokeObjectURL(url);
  }
}

interface EditableMomentRecord {
  id: string;
  title: string;
  caption: string;
  takenAtMs: number;
  takenAtInput: string;
  displayTimestamp: string;
  location: string;
  coordinates: string;
  altitude: string;
  device: string;
  lens: string;
  iso: string;
  focalLength: string;
  ev: string;
  aperture: string;
  shutter: string;
  dimensions: string;
  megapixels: string;
  format: string;
  fileSize: string;
  colorSpace: string;
  hdr: boolean;
  livePhoto: boolean;
  liveVideoSrc: string;
  raw: boolean;
  mode: string;
  album: string;
  featured: boolean;
  aspect: string;
  thumbSrc: string;
}

export class MomentStudioController {
  private dialog: HTMLDialogElement | null = null;
  private abortController = new AbortController();
  private authState: AuthStatusResponse | null = null;
  private selectedFile: File | null = null;
  private selectedLiveVideo: File | null = null;
  private hasEmbeddedLiveVideo = false;
  private previewObjectUrl: string | null = null;
  private formatOverride = "";
  private showBindFormInLoggedView = false;
  private activeTab: "upload" | "manage" = "upload";
  private managedEntries: EditableMomentRecord[] | null = null;
  private loadingEntries = false;
  private editingEntry: EditableMomentRecord | null = null;
  private pendingEditId: string | null = null;
  private openedDirectlyForEdit = false;
  private hasPendingReload = false;
  private statusNotice = "";
  private shortcutPanelOpen: boolean | null = null;
  private lastShortcutRunUrl = "";
  private freshlyCreatedToken: { token: string; label: string } | null = null;

  mount(_gallery: HTMLElement) {
    const { signal } = this.abortController;

    window.addEventListener(
      "hashchange",
      () => {
        if (isStudioHash()) {
          void this.open();
        }
      },
      { signal },
    );

    if (isStudioHash()) {
      void this.open();
    }
  }

  destroy() {
    this.abortController.abort();
    this.revokePreviewUrl();
    this.dialog?.remove();
    this.dialog = null;
  }

  private revokePreviewUrl() {
    if (this.previewObjectUrl) {
      URL.revokeObjectURL(this.previewObjectUrl);
      this.previewObjectUrl = null;
    }
  }

  private ensureDialog(): HTMLDialogElement {
    const existing = document.getElementById(STUDIO_DIALOG_ID);
    if (existing instanceof HTMLDialogElement) {
      this.dialog = existing;
      return existing;
    }

    const dialog = document.createElement("dialog");
    dialog.id = STUDIO_DIALOG_ID;
    dialog.className = "moment-studio-dialog";
    dialog.setAttribute("aria-label", "Moment Photo Studio");

    dialog.addEventListener("click", (event) => {
      if (event.target === dialog) {
        this.close();
      }
    });
    dialog.addEventListener("close", () => {
      clearStudioHash();
      if (this.hasPendingReload) {
        this.hasPendingReload = false;
        window.location.assign("/moment/");
      }
    });

    document.body.append(dialog);
    this.dialog = dialog;
    return dialog;
  }

  private syncGalleryAuthDataset() {
    const state = this.authState;
    const gallery = document.querySelector("[data-moment-gallery]");
    if (!(gallery instanceof HTMLElement)) return;
    if (state?.authenticated && state.csrfToken) {
      gallery.dataset.momentAuthenticated = "true";
      gallery.dataset.momentCsrf = state.csrfToken;
      const fab = gallery.querySelector("[data-moment-studio-open]");
      if (fab instanceof HTMLElement) {
        fab.dataset.momentStudioState = "authenticated";
        fab.setAttribute("aria-label", "Add or manage Moment photos");
        fab.setAttribute("title", "Upload / Manage photos");
      }
    }
  }

  private async fetchManagedEntries(): Promise<EditableMomentRecord[]> {
    this.loadingEntries = true;
    try {
      const res = await fetch("/api/moment/entries", {
        credentials: "same-origin",
        headers: { Accept: "application/json" },
      });
      if (!res.ok) return [];
      const data = (await res.json()) as { entries?: EditableMomentRecord[] };
      this.managedEntries = Array.isArray(data.entries) ? data.entries : [];
      return this.managedEntries;
    } catch {
      return this.managedEntries ?? [];
    } finally {
      this.loadingEntries = false;
    }
  }

  private async fetchSingleEditableEntry(
    id: string,
  ): Promise<EditableMomentRecord | null> {
    try {
      const res = await fetch(
        `/api/moment/entries?id=${encodeURIComponent(id)}`,
        {
          credentials: "same-origin",
          headers: { Accept: "application/json" },
        },
      );
      if (!res.ok) return null;
      const data = (await res.json()) as { entry?: EditableMomentRecord };
      return data.entry ?? null;
    } catch {
      return null;
    }
  }

  async open(initialTab: "upload" | "manage" = "upload") {
    this.activeTab = initialTab;
    this.editingEntry = null;
    this.pendingEditId = null;
    this.openedDirectlyForEdit = false;
    this.selectedFile = null;
    this.selectedLiveVideo = null;
    this.hasEmbeddedLiveVideo = false;
    this.formatOverride = "";
    this.statusNotice = "";
    this.freshlyCreatedToken = null;
    await this.openSheet();
  }

  async openEdit(entry: MomentEditableEntry) {
    this.activeTab = "manage";
    this.editingEntry = null;
    this.pendingEditId = entry.id;
    this.openedDirectlyForEdit = true;
    this.selectedFile = null;
    this.selectedLiveVideo = null;
    this.hasEmbeddedLiveVideo = false;
    this.formatOverride = "";
    this.statusNotice = "";
    this.freshlyCreatedToken = null;
    await this.openSheet();
  }

  async openEditById(entryId: string) {
    this.activeTab = "manage";
    this.editingEntry = null;
    this.pendingEditId = entryId;
    this.openedDirectlyForEdit = true;
    this.selectedFile = null;
    this.selectedLiveVideo = null;
    this.hasEmbeddedLiveVideo = false;
    this.formatOverride = "";
    this.statusNotice = "";
    this.freshlyCreatedToken = null;
    await this.openSheet();
  }

  private async openSheet() {
    const dialog = this.ensureDialog();
    dialog.innerHTML = `
      <div class="moment-studio-sheet">
        <header class="moment-studio-header">
          <h2 class="moment-studio-heading">Moment Studio</h2>
          <button type="button" class="moment-studio-close" data-studio-close aria-label="Close Studio">×</button>
        </header>
        <p class="moment-studio-status">Checking authentication…</p>
      </div>
    `;
    dialog
      .querySelector("[data-studio-close]")
      ?.addEventListener("click", () => this.close());

    if (!dialog.open) {
      dialog.showModal();
    }

    await this.refreshAuthState();
    await this.hydrateAuthenticatedState();
    this.render();
  }

  private async hydrateAuthenticatedState() {
    if (!this.authState?.authenticated) return;
    this.syncGalleryAuthDataset();
    if (this.pendingEditId) {
      const targetId = this.pendingEditId;
      const loaded = await this.fetchSingleEditableEntry(targetId);
      if (loaded) {
        this.editingEntry = loaded;
        this.pendingEditId = null;
      } else {
        this.pendingEditId = null;
        this.activeTab = "manage";
        await this.fetchManagedEntries();
      }
      return;
    }
    await this.fetchManagedEntries();
  }

  close() {
    clearStudioHash();
    if (this.dialog?.open) {
      this.dialog.close();
    }
  }

  private async refreshAuthState() {
    try {
      const response = await fetch("/api/moment/auth", {
        credentials: "same-origin",
        headers: { Accept: "application/json" },
      });
      if (response.ok) {
        this.authState = (await response.json()) as AuthStatusResponse;
      }
    } catch {
      this.authState = null;
    }
  }

  private render(errorMessage = "") {
    const dialog = this.dialog;
    if (!dialog) return;

    const state = this.authState;
    const sheet = document.createElement("div");
    sheet.className = "moment-studio-sheet";

    const header = document.createElement("header");
    header.className = "moment-studio-header";

    const heading = document.createElement("h2");
    heading.className = "moment-studio-heading";
    heading.textContent = !state?.authenticated
      ? "Moment Passkey"
      : this.editingEntry
        ? "编辑照片信息"
        : this.activeTab === "manage"
          ? "管理已上传照片"
          : "Publish Moment";

    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "moment-studio-close";
    closeBtn.setAttribute("aria-label", "Close Studio");
    closeBtn.textContent = "×";
    closeBtn.addEventListener("click", () => this.close());

    header.append(heading, closeBtn);
    sheet.append(header);

    if (this.statusNotice) {
      const notice = document.createElement("p");
      notice.className = "moment-studio-notice";
      notice.setAttribute("role", "status");
      notice.textContent = this.statusNotice;
      sheet.append(notice);
    }

    if (errorMessage) {
      const alert = document.createElement("p");
      alert.className = "moment-studio-error";
      alert.setAttribute("role", "alert");
      alert.textContent = errorMessage;
      sheet.append(alert);
    }

    if (!state) {
      const msg = document.createElement("p");
      msg.className = "moment-studio-status";
      msg.textContent = "Unable to connect to Moment authentication service.";
      sheet.append(msg);
    } else if (!state.configured) {
      const msg = document.createElement("p");
      msg.className = "moment-studio-status";
      msg.textContent =
        "Set MOMENT_ADMIN_SECRET in server .env or GitHub Secrets to bind your first Face ID Passkey.";
      sheet.append(msg);
    } else if (!state.authenticated) {
      this.renderUnauthenticated(sheet, state);
    } else {
      this.syncGalleryAuthDataset();
      if (!this.openedDirectlyForEdit) {
        sheet.append(this.createModeTabs());
      }
      if (this.editingEntry) {
        this.renderEditEntry(sheet, state, this.editingEntry);
      } else if (this.activeTab === "manage") {
        this.renderManageEntries(sheet, state);
      } else {
        this.renderAuthenticatedUpload(sheet, state);
      }
    }

    dialog.replaceChildren(sheet);
  }

  private createModeTabs(): HTMLElement {
    const nav = document.createElement("div");
    nav.className = "moment-studio-tabs";
    nav.setAttribute("role", "tablist");

    const uploadTab = document.createElement("button");
    uploadTab.type = "button";
    uploadTab.className = "moment-studio-tab";
    uploadTab.setAttribute("role", "tab");
    const isUploadActive = this.activeTab === "upload" && !this.editingEntry;
    uploadTab.setAttribute("aria-selected", isUploadActive ? "true" : "false");
    uploadTab.textContent = "上传新照片";
    uploadTab.addEventListener("click", () => {
      this.activeTab = "upload";
      this.editingEntry = null;
      this.statusNotice = "";
      this.render();
    });

    const countLabel =
      this.managedEntries !== null ? ` (${this.managedEntries.length})` : "";
    const manageTab = document.createElement("button");
    manageTab.type = "button";
    manageTab.className = "moment-studio-tab";
    manageTab.setAttribute("role", "tab");
    const isManageActive =
      this.activeTab === "manage" || Boolean(this.editingEntry);
    manageTab.setAttribute("aria-selected", isManageActive ? "true" : "false");
    manageTab.textContent = `管理 / 编辑已上传${countLabel}`;
    manageTab.addEventListener("click", async () => {
      this.activeTab = "manage";
      this.editingEntry = null;
      this.statusNotice = "";
      this.render();
      if (this.managedEntries === null) {
        await this.fetchManagedEntries();
        this.render();
      }
    });

    nav.append(uploadTab, manageTab);
    return nav;
  }

  private renderUnauthenticated(
    container: HTMLElement,
    state: AuthStatusResponse,
  ) {
    const supportsWebAuthn =
      typeof window.PublicKeyCredential !== "undefined" &&
      Boolean(navigator.credentials);

    if (!supportsWebAuthn) {
      const unsupported = document.createElement("p");
      unsupported.className = "moment-studio-error";
      unsupported.textContent =
        "This browser does not support Face ID / WebAuthn Passkeys (ensure HTTPS or localhost in Safari/Chrome).";
      container.append(unsupported);
      return;
    }

    if (state.hasPasskey) {
      const intro = document.createElement("p");
      intro.className = "moment-studio-hint";
      intro.textContent =
        "Verify with Face ID or Touch ID to upload and manage Moment photos.";

      const loginBtn = document.createElement("button");
      loginBtn.type = "button";
      loginBtn.className = "moment-studio-primary-btn";
      loginBtn.textContent = "Sign in with Face ID / Passkey";
      loginBtn.addEventListener("click", () => {
        loginBtn.disabled = true;
        loginBtn.textContent = "Waiting for Face ID…";
        void this.handlePasskeyLogin();
      });

      container.append(intro, loginBtn);

      if (state.canBindWithSecret) {
        const bindDetails = document.createElement("details");
        bindDetails.className = "moment-studio-details";
        const summary = document.createElement("summary");
        summary.textContent = "Bind another device with setup secret";
        bindDetails.append(summary);
        bindDetails.append(this.createBindPasskeyForm(true));
        container.append(bindDetails);
      }
      return;
    }

    const firstIntro = document.createElement("p");
    firstIntro.className = "moment-studio-hint";
    firstIntro.textContent =
      "First-time setup: enter MOMENT_ADMIN_SECRET once to bind your iPhone Face ID Passkey.";
    container.append(firstIntro, this.createBindPasskeyForm(true));
  }

  private createBindPasskeyForm(requireSecret: boolean): HTMLFormElement {
    const form = document.createElement("form");
    form.className = "moment-studio-form";

    let secretInput: HTMLInputElement | null = null;
    if (requireSecret) {
      const secretLabel = document.createElement("label");
      secretLabel.className = "moment-studio-field";
      const span = document.createElement("span");
      span.textContent = "Admin Setup Secret";
      secretInput = document.createElement("input");
      secretInput.type = "password";
      secretInput.required = true;
      secretInput.autocomplete = "current-password";
      secretInput.placeholder = "MOMENT_ADMIN_SECRET";
      secretLabel.append(span, secretInput);
      form.append(secretLabel);
    }

    const labelField = document.createElement("label");
    labelField.className = "moment-studio-field";
    const labelSpan = document.createElement("span");
    labelSpan.textContent = "Device Label";
    const labelInput = document.createElement("input");
    labelInput.type = "text";
    labelInput.value = /iPhone/i.test(navigator.userAgent)
      ? "iPhone Face ID"
      : /iPad/i.test(navigator.userAgent)
        ? "iPad Face ID"
        : /Mac/i.test(navigator.userAgent)
          ? "Mac Touch ID"
          : "Passkey Device";
    labelInput.maxLength = 64;
    labelField.append(labelSpan, labelInput);

    const submitBtn = document.createElement("button");
    submitBtn.type = "submit";
    submitBtn.className = "moment-studio-primary-btn";
    submitBtn.textContent = "Bind Face ID Passkey";

    form.append(labelField, submitBtn);

    form.addEventListener("submit", (event) => {
      event.preventDefault();
      submitBtn.disabled = true;
      submitBtn.textContent = "Prompting Face ID…";
      void this.handlePasskeyRegistration(
        secretInput?.value ?? "",
        labelInput.value.trim() || "Passkey",
      );
    });

    return form;
  }

  private async handlePasskeyRegistration(setupSecret: string, label: string) {
    try {
      const headers: Record<string, string> = {
        "Content-Type": "application/json",
      };
      if (this.authState?.csrfToken) {
        headers["X-Moment-CSRF"] = this.authState.csrfToken;
      }

      const optRes = await fetch("/api/moment/auth", {
        method: "POST",
        credentials: "same-origin",
        headers,
        body: JSON.stringify({
          action: "register-options",
          setupSecret: setupSecret || undefined,
        }),
      });
      const optJson = (await optRes.json()) as {
        message?: string;
        options?: {
          challenge: string;
          rp: PublicKeyCredentialRpEntity;
          user: { id: string; name: string; displayName: string };
          pubKeyCredParams: PublicKeyCredentialParameters[];
          excludeCredentials?: Array<{ type: "public-key"; id: string }>;
          authenticatorSelection?: AuthenticatorSelectionCriteria;
          timeout?: number;
          attestation?: AttestationConveyancePreference;
        };
      };

      if (!optRes.ok || !optJson.options) {
        this.render(optJson.message || "Failed to start Passkey registration.");
        return;
      }

      const rawOptions = optJson.options;
      const publicKey: PublicKeyCredentialCreationOptions = {
        challenge: base64UrlToUint8Array(rawOptions.challenge),
        rp: rawOptions.rp,
        user: {
          id: base64UrlToUint8Array(rawOptions.user.id),
          name: rawOptions.user.name,
          displayName: rawOptions.user.displayName,
        },
        pubKeyCredParams: rawOptions.pubKeyCredParams,
        excludeCredentials: (rawOptions.excludeCredentials ?? []).map((c) => ({
          type: "public-key",
          id: base64UrlToUint8Array(c.id),
        })),
        authenticatorSelection: rawOptions.authenticatorSelection,
        timeout: rawOptions.timeout,
        attestation: rawOptions.attestation,
      };

      const created = (await navigator.credentials.create({
        publicKey,
      })) as PublicKeyCredential | null;
      if (!created) {
        this.render("Passkey creation was cancelled.");
        return;
      }

      const attestation = created.response as AuthenticatorAttestationResponse;
      const verifyRes = await fetch("/api/moment/auth", {
        method: "POST",
        credentials: "same-origin",
        headers,
        body: JSON.stringify({
          action: "register-verify",
          setupSecret: setupSecret || undefined,
          challenge: rawOptions.challenge,
          label,
          credential: {
            id: created.id,
            rawId: arrayBufferToBase64Url(created.rawId),
            type: created.type,
            response: {
              clientDataJSON: arrayBufferToBase64Url(
                attestation.clientDataJSON,
              ),
              attestationObject: arrayBufferToBase64Url(
                attestation.attestationObject,
              ),
            },
          },
        }),
      });

      const verifyJson = (await verifyRes.json()) as { message?: string };
      if (!verifyRes.ok) {
        this.render(
          verifyJson.message || "Passkey verification failed on server.",
        );
        return;
      }

      this.showBindFormInLoggedView = false;
      await this.refreshAuthState();
      await this.hydrateAuthenticatedState();
      this.render();
    } catch (error) {
      this.render(
        error instanceof Error
          ? error.message
          : "Face ID Passkey binding failed.",
      );
    }
  }

  private async handlePasskeyLogin() {
    try {
      const optRes = await fetch("/api/moment/auth", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "login-options" }),
      });
      const optJson = (await optRes.json()) as {
        message?: string;
        options?: {
          challenge: string;
          rpId: string;
          allowCredentials: Array<{ type: "public-key"; id: string }>;
          userVerification: UserVerificationRequirement;
          timeout: number;
        };
      };

      if (!optRes.ok || !optJson.options) {
        this.render(optJson.message || "Failed to start Face ID sign-in.");
        return;
      }

      const rawOptions = optJson.options;
      const assertion = (await navigator.credentials.get({
        publicKey: {
          challenge: base64UrlToUint8Array(rawOptions.challenge),
          rpId: rawOptions.rpId,
          allowCredentials: rawOptions.allowCredentials.map((c) => ({
            type: "public-key",
            id: base64UrlToUint8Array(c.id),
          })),
          userVerification: rawOptions.userVerification,
          timeout: rawOptions.timeout,
        },
      })) as PublicKeyCredential | null;

      if (!assertion) {
        this.render("Face ID sign-in was cancelled.");
        return;
      }

      const response = assertion.response as AuthenticatorAssertionResponse;
      const verifyRes = await fetch("/api/moment/auth", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "login-verify",
          challenge: rawOptions.challenge,
          credential: {
            id: assertion.id,
            rawId: arrayBufferToBase64Url(assertion.rawId),
            type: assertion.type,
            response: {
              clientDataJSON: arrayBufferToBase64Url(response.clientDataJSON),
              authenticatorData: arrayBufferToBase64Url(
                response.authenticatorData,
              ),
              signature: arrayBufferToBase64Url(response.signature),
              userHandle: response.userHandle
                ? arrayBufferToBase64Url(response.userHandle)
                : null,
            },
          },
        }),
      });

      const verifyJson = (await verifyRes.json()) as { message?: string };
      if (!verifyRes.ok) {
        this.render(verifyJson.message || "Face ID authentication failed.");
        return;
      }

      await this.refreshAuthState();
      await this.hydrateAuthenticatedState();
      this.render();
    } catch (error) {
      this.render(
        error instanceof Error ? error.message : "Face ID sign-in failed.",
      );
    }
  }

  private renderAuthenticatedUpload(
    container: HTMLElement,
    state: AuthStatusResponse,
  ) {
    const csrfToken = state.csrfToken ?? "";
    const gallery = document.querySelector("[data-moment-gallery]");
    if (gallery instanceof HTMLElement && csrfToken) {
      gallery.dataset.momentAuthenticated = "true";
      gallery.dataset.momentCsrf = csrfToken;
      const fab = gallery.querySelector("[data-moment-studio-open]");
      if (fab instanceof HTMLElement) {
        fab.dataset.momentStudioState = "authenticated";
        fab.setAttribute("aria-label", "Add photo to Moment");
        fab.setAttribute("title", "Add photo");
      }
    }

    const form = document.createElement("form");
    form.className = "moment-studio-form";

    // 1. Photo / Live Photo / Short Video Picker + Preview
    const pickerWrap = document.createElement("label");
    pickerWrap.className = "moment-studio-dropzone";

    const fileInput = document.createElement("input");
    fileInput.type = "file";
    fileInput.multiple = true;
    // Omitting .heic prompts iOS Photos Picker to deliver full-res JPEG with
    // EXIF intact, while accepting .mov/.mp4 enables paired Live Photo or
    // "Save as Video" uploads without server-side ffmpeg.
    fileInput.accept =
      "image/jpeg,image/png,image/webp,image/avif,video/quicktime,video/mp4,.mov,.mp4,.m4v";
    fileInput.className = "moment-sr-only";

    const previewImg = document.createElement("img");
    previewImg.className = "moment-studio-preview";
    previewImg.hidden = true;
    previewImg.alt = "Selected photo preview";

    const pickerText = document.createElement("span");
    pickerText.className = "moment-studio-dropzone-label";
    pickerText.textContent =
      "Tap to choose photo, photo + .mov pair, or Live video (.mov/.mp4)";

    const exifSummary = document.createElement("span");
    exifSummary.className = "moment-studio-exif-banner";
    exifSummary.hidden = true;

    pickerWrap.append(fileInput, previewImg, pickerText);

    // Optional Companion Live Photo Video Picker
    const livePickerRow = document.createElement("div");
    livePickerRow.className = "moment-studio-live-picker";

    const livePickerLabel = document.createElement("span");
    livePickerLabel.textContent = "Live Video: none (optional .mov / .mp4)";

    const livePickerActions = document.createElement("div");
    livePickerActions.className = "moment-studio-live-picker-actions";

    const liveVideoInput = document.createElement("input");
    liveVideoInput.type = "file";
    liveVideoInput.accept = "video/quicktime,video/mp4,.mov,.mp4,.m4v";
    liveVideoInput.className = "moment-sr-only";

    const chooseLiveBtn = document.createElement("button");
    chooseLiveBtn.type = "button";
    chooseLiveBtn.className = "moment-studio-pill-btn";
    chooseLiveBtn.textContent = "+ Attach .mov / .mp4";
    chooseLiveBtn.addEventListener("click", () => liveVideoInput.click());

    const clearLiveBtn = document.createElement("button");
    clearLiveBtn.type = "button";
    clearLiveBtn.className = "moment-studio-link-btn";
    clearLiveBtn.textContent = "Remove";
    clearLiveBtn.hidden = true;

    livePickerActions.append(chooseLiveBtn, clearLiveBtn);
    livePickerRow.append(liveVideoInput, livePickerLabel, livePickerActions);

    form.append(pickerWrap, livePickerRow, exifSummary);

    // 2. Primary fields
    const makeInput = (
      labelText: string,
      name: string,
      placeholder = "",
      required = false,
      type = "text",
    ) => {
      const wrap = document.createElement("label");
      wrap.className = "moment-studio-field";
      const span = document.createElement("span");
      span.textContent = labelText;
      const input = document.createElement("input");
      input.type = type;
      input.name = name;
      if (placeholder) input.placeholder = placeholder;
      input.required = required;
      if (type === "datetime-local") input.step = "1";
      wrap.append(span, input);
      return { wrap, input };
    };

    const titleField = makeInput("Title *", "title", "Photo title", true);
    const takenAtField = makeInput(
      "Capture Time (排序依据，最新在最上方)",
      "takenAt",
      "",
      false,
      "datetime-local",
    );

    const missingDateWarning = document.createElement("p");
    missingDateWarning.className = "moment-studio-warning";
    missingDateWarning.hidden = true;
    missingDateWarning.textContent =
      "未从文件检测到原始拍摄时间（如微信保存图），请手动选择拍摄日期；留空将按当前上传时间排在最上方。";

    const locationField = makeInput(
      "Location",
      "location",
      "e.g. Kyoto · Pontocho",
    );

    const captionWrap = document.createElement("label");
    captionWrap.className = "moment-studio-field";
    const captionLabel = document.createElement("span");
    captionLabel.textContent = "Caption";
    const captionInput = document.createElement("textarea");
    captionInput.name = "caption";
    captionInput.rows = 2;
    captionInput.placeholder = "Optional note about this moment…";
    captionWrap.append(captionLabel, captionInput);

    // GPS Privacy Box (default unchecked!)
    const gpsBox = document.createElement("label");
    gpsBox.className = "moment-studio-gps-guard";
    gpsBox.hidden = true;
    const gpsCheck = document.createElement("input");
    gpsCheck.type = "checkbox";
    gpsCheck.name = "includeGps";
    gpsCheck.value = "true";
    gpsCheck.checked = false;
    const gpsText = document.createElement("span");
    gpsBox.append(gpsCheck, gpsText);

    // Quick toggles
    const togglesRow = document.createElement("div");
    togglesRow.className = "moment-studio-toggles";
    const makeCheckbox = (label: string, name: string) => {
      const lbl = document.createElement("label");
      lbl.className = "moment-studio-toggle-chip";
      const cb = document.createElement("input");
      cb.type = "checkbox";
      cb.name = name;
      cb.value = "true";
      const txt = document.createElement("span");
      txt.textContent = label;
      lbl.append(cb, txt);
      return { lbl, cb };
    };
    const featuredToggle = makeCheckbox("Featured", "featured");
    const liveToggle = makeCheckbox("LIVE", "livePhoto");
    const hdrToggle = makeCheckbox("HDR", "hdr");
    togglesRow.append(featuredToggle.lbl, liveToggle.lbl, hdrToggle.lbl);

    const liveHint = document.createElement("p");
    liveHint.id = "moment-studio-live-hint";
    liveHint.className = "moment-studio-warning";
    liveHint.setAttribute("role", "status");
    liveHint.setAttribute("aria-live", "polite");
    liveHint.hidden = true;
    const liveHintText = document.createElement("span");
    liveHintText.textContent =
      "提示：iOS Safari 网页选图受系统限制只传静态照片，单勾 LIVE 不会播放实况。请上方附带 .mov / .mp4，或使用下方「iOS 快捷指令」从照片 App 分享上传真·实况。";
    const jumpShortcutBtn = document.createElement("button");
    jumpShortcutBtn.type = "button";
    jumpShortcutBtn.className = "moment-studio-link-btn";
    jumpShortcutBtn.textContent = "展开快捷指令一键配置";
    liveHint.append(
      liveHintText,
      document.createTextNode(" "),
      jumpShortcutBtn,
    );
    liveToggle.cb.setAttribute("aria-describedby", liveHint.id);

    // 3. Collapsible Apple Photos EXIF Details
    const exifDetails = document.createElement("details");
    exifDetails.className = "moment-studio-details";
    const exifDetailsSummary = document.createElement("summary");
    exifDetailsSummary.textContent =
      "Camera, Exposure & Image Details (Auto EXIF)";
    const exifGrid = document.createElement("div");
    exifGrid.className = "moment-studio-grid";

    const albumField = makeInput("Album", "album", "e.g. Night");
    const deviceField = makeInput(
      "Device / Camera",
      "device",
      "Apple iPhone 16 Pro",
    );
    const lensField = makeInput("Lens", "lens", "Main Camera — 24 mm ƒ/1.78");
    const isoField = makeInput("ISO", "iso", "ISO 64");
    const focalField = makeInput("Focal Length", "focalLength", "24 mm");
    const evField = makeInput("EV", "ev", "0 ev");
    const apertureField = makeInput("Aperture", "aperture", "ƒ/1.78");
    const shutterField = makeInput("Shutter", "shutter", "1/125 s");
    const modeField = makeInput("Mode Badge", "mode", "e.g. Night Mode");
    const formatField = makeInput("Format", "format", "HEIF / JPEG / ProRAW");
    const colorSpaceField = makeInput(
      "Color Space",
      "colorSpace",
      "Display P3",
    );

    exifGrid.append(
      albumField.wrap,
      deviceField.wrap,
      lensField.wrap,
      isoField.wrap,
      focalField.wrap,
      evField.wrap,
      apertureField.wrap,
      shutterField.wrap,
      modeField.wrap,
      formatField.wrap,
      colorSpaceField.wrap,
    );
    exifDetails.append(exifDetailsSummary, exifGrid);

    const publishBtn = document.createElement("button");
    publishBtn.type = "submit";
    publishBtn.className = "moment-studio-primary-btn";
    publishBtn.textContent = "Publish Photo";

    form.append(
      titleField.wrap,
      takenAtField.wrap,
      missingDateWarning,
      locationField.wrap,
      gpsBox,
      captionWrap,
      togglesRow,
      liveHint,
      exifDetails,
      publishBtn,
    );

    const syncLiveVideoUi = () => {
      if (this.selectedLiveVideo) {
        livePickerLabel.textContent = `Live Video: ${this.selectedLiveVideo.name} (${formatByteLabel(this.selectedLiveVideo.size)})`;
        chooseLiveBtn.textContent = "Replace";
        clearLiveBtn.hidden = false;
        liveToggle.cb.checked = true;
        liveHint.hidden = true;
      } else if (this.hasEmbeddedLiveVideo) {
        livePickerLabel.textContent =
          "Live Video: 已检测到照片内嵌实况视频（发布后自动可播）";
        chooseLiveBtn.textContent = "Replace";
        clearLiveBtn.hidden = true;
        liveToggle.cb.checked = true;
        liveHint.hidden = true;
      } else {
        livePickerLabel.textContent = "Live Video: none (optional .mov / .mp4)";
        chooseLiveBtn.textContent = "+ Attach .mov / .mp4";
        clearLiveBtn.hidden = true;
        liveHint.hidden = !liveToggle.cb.checked;
      }
    };

    liveToggle.cb.addEventListener("change", () => {
      syncLiveVideoUi();
    });

    const runInspect = async (
      photoFile: File | null,
      videoFile: File | null,
    ) => {
      if (!photoFile && !videoFile) return;
      exifSummary.hidden = false;
      exifSummary.textContent = "Reading EXIF & QuickTime metadata…";

      try {
        const inspectForm = new FormData();
        if (photoFile) inspectForm.set("photo", photoFile);
        if (videoFile) inspectForm.set("liveVideo", videoFile);
        const res = await fetch("/api/moment/inspect", {
          method: "POST",
          credentials: "same-origin",
          headers: { "X-Moment-CSRF": csrfToken },
          body: inspectForm,
        });
        const info = (await res.json()) as InspectPhotoResponse & {
          message?: string;
        };

        if (!res.ok) {
          exifSummary.textContent =
            info.message || "Could not inspect media metadata.";
          return;
        }

        if (!titleField.input.value.trim() && info.suggestedTitle) {
          titleField.input.value = info.suggestedTitle;
        }
        const localTaken = toDateTimeLocalValue(info.takenAt);
        if (localTaken) {
          takenAtField.input.value = localTaken;
          missingDateWarning.hidden = true;
        } else if (!takenAtField.input.value) {
          missingDateWarning.hidden = false;
        }

        if (photoFile) {
          this.hasEmbeddedLiveVideo = Boolean(info.hasEmbeddedLiveVideo);
          syncLiveVideoUi();
          deviceField.input.value = info.device;
          lensField.input.value = info.lens;
          isoField.input.value = info.iso;
          focalField.input.value = info.focalLength;
          evField.input.value = info.ev;
          apertureField.input.value = info.aperture;
          shutterField.input.value = info.shutter;
          formatField.input.value = this.formatOverride || info.format;
          colorSpaceField.input.value = info.colorSpace;

          const detectedParts = [
            info.takenAt ? info.takenAt.slice(0, 16) : "",
            info.device,
            info.focalLength,
            info.aperture,
            info.shutter,
            info.iso,
            info.megapixels,
            info.dimensions,
            this.formatOverride || info.format,
            info.colorSpace,
          ].filter(Boolean);
          exifSummary.textContent =
            detectedParts.length > 0
              ? `EXIF: ${detectedParts.join(" · ")}`
              : "Photo ready (no embedded camera EXIF found; fill optional fields below).";

          if (info.hasGps && info.coordinates) {
            gpsBox.hidden = false;
            gpsCheck.checked = false;
            gpsText.textContent = `Publish exact GPS (${info.coordinates}${info.altitude ? ` · ${info.altitude}` : ""}) — off by default for privacy`;
          } else {
            gpsBox.hidden = true;
            gpsCheck.checked = false;
          }
        } else if (info.takenAt) {
          exifSummary.textContent = `Live video capture time: ${info.takenAt}`;
        }
      } catch {
        exifSummary.textContent = "Media selected (offline preview).";
      }
    };

    clearLiveBtn.addEventListener("click", () => {
      this.selectedLiveVideo = null;
      liveVideoInput.value = "";
      syncLiveVideoUi();
    });

    liveVideoInput.addEventListener("change", async () => {
      const picked = liveVideoInput.files?.[0];
      if (!picked) return;
      this.selectedLiveVideo = picked;
      syncLiveVideoUi();
      if (!takenAtField.input.value) {
        await runInspect(null, picked);
      }
    });

    fileInput.addEventListener("change", async () => {
      const pickedFiles = Array.from(fileInput.files ?? []);
      if (pickedFiles.length === 0) return;

      const pickedImage = pickedFiles.find((f) => !isVideoFile(f)) ?? null;
      const pickedVideo = pickedFiles.find((f) => isVideoFile(f)) ?? null;

      this.revokePreviewUrl();
      missingDateWarning.hidden = true;
      this.hasEmbeddedLiveVideo = false;

      let uploadPhoto: File | null = null;
      let originalFormatOverride = "";

      if (pickedImage) {
        const normalized = await normalizeSelectedImageFile(pickedImage);
        uploadPhoto = normalized.uploadFile;
        originalFormatOverride = normalized.originalFormatOverride ?? "";
        if (pickedVideo) {
          this.selectedLiveVideo = pickedVideo;
        }
      } else if (pickedVideo) {
        exifSummary.hidden = false;
        exifSummary.textContent =
          "Extracting crisp cover frame from Live video…";
        try {
          uploadPhoto = await extractPosterFrameFromVideo(pickedVideo);
          originalFormatOverride = "Live Video";
          this.selectedLiveVideo = pickedVideo;
        } catch (error) {
          exifSummary.textContent =
            error instanceof Error
              ? error.message
              : "Could not extract cover frame from video.";
          return;
        }
      }

      if (!uploadPhoto) return;

      this.selectedFile = uploadPhoto;
      this.formatOverride = originalFormatOverride;
      syncLiveVideoUi();

      this.previewObjectUrl = URL.createObjectURL(uploadPhoto);
      previewImg.src = this.previewObjectUrl;
      previewImg.hidden = false;
      pickerText.textContent = this.selectedLiveVideo
        ? `${uploadPhoto.name} + LIVE (${this.selectedLiveVideo.name}) — Tap to replace`
        : `${uploadPhoto.name} (Tap to replace)`;

      await runInspect(uploadPhoto, this.selectedLiveVideo);
    });

    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      const photoToUpload = this.selectedFile;
      if (!photoToUpload) {
        this.render("Please choose a photo or Live video first.");
        return;
      }

      publishBtn.disabled = true;
      publishBtn.textContent = this.selectedLiveVideo
        ? "Uploading photo + Live clip…"
        : "Uploading & optimizing WebP…";

      try {
        const submitData = new FormData(form);
        submitData.set("photo", photoToUpload);
        const formattedTaken = fromDateTimeLocalValue(takenAtField.input.value);
        if (formattedTaken) {
          submitData.set("takenAt", formattedTaken);
        } else {
          submitData.delete("takenAt");
        }
        if (this.selectedLiveVideo) {
          submitData.set("liveVideo", this.selectedLiveVideo);
          submitData.set("livePhoto", "true");
        }
        const res = await fetch("/api/moment/entries", {
          method: "POST",
          credentials: "same-origin",
          headers: { "X-Moment-CSRF": csrfToken },
          body: submitData,
        });
        const payload = (await res.json()) as { message?: string };
        if (!res.ok) {
          publishBtn.disabled = false;
          publishBtn.textContent = "Publish Photo";
          this.render(payload.message || "Upload failed.");
          return;
        }

        clearStudioHash();
        this.close();
        window.location.assign("/moment/");
      } catch (error) {
        publishBtn.disabled = false;
        publishBtn.textContent = "Publish Photo";
        this.render(
          error instanceof Error
            ? error.message
            : "Network error during upload.",
        );
      }
    });

    container.append(form);

    // 4. iOS Shortcuts Live Photo Direct Upload Section
    const shortcutSection = this.createShortcutSection(state, csrfToken);
    jumpShortcutBtn.addEventListener("click", () => {
      this.shortcutPanelOpen = true;
      shortcutSection.open = true;
      shortcutSection.scrollIntoView({ behavior: "smooth", block: "nearest" });
    });
    container.append(shortcutSection);

    // 5. Device Management & Logout Footer
    const footer = document.createElement("footer");
    footer.className = "moment-studio-footer";

    const devicesText = document.createElement("span");
    devicesText.className = "moment-studio-devices";
    devicesText.textContent = `Passkeys: ${state.passkeys.map((p) => p.label).join(", ") || "Active"}`;

    const footerActions = document.createElement("div");
    footerActions.className = "moment-studio-footer-actions";

    const addDeviceBtn = document.createElement("button");
    addDeviceBtn.type = "button";
    addDeviceBtn.className = "moment-studio-link-btn";
    addDeviceBtn.textContent = this.showBindFormInLoggedView
      ? "Cancel add device"
      : "+ Add device";
    addDeviceBtn.addEventListener("click", () => {
      this.showBindFormInLoggedView = !this.showBindFormInLoggedView;
      this.render();
    });

    const logoutBtn = document.createElement("button");
    logoutBtn.type = "button";
    logoutBtn.className = "moment-studio-link-btn";
    logoutBtn.textContent = "Sign out";
    logoutBtn.addEventListener("click", async () => {
      await fetch("/api/moment/auth", {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "Content-Type": "application/json",
          "X-Moment-CSRF": csrfToken,
        },
        body: JSON.stringify({ action: "logout" }),
      });
      clearStudioHash();
      window.location.assign("/moment/");
    });

    footerActions.append(addDeviceBtn, logoutBtn);
    footer.append(devicesText, footerActions);
    container.append(footer);

    if (this.showBindFormInLoggedView) {
      container.append(this.createBindPasskeyForm(false));
    }
  }

  private createShortcutSection(
    state: AuthStatusResponse,
    csrfToken: string,
  ): HTMLDetailsElement {
    const details = document.createElement("details");
    details.className = "moment-studio-details";
    const isIos = /iPhone|iPad|iPod/i.test(navigator.userAgent);
    const hasUsedShortcut = (state.apiTokens ?? []).some(
      (tok) => tok.lastUsedAt > tok.createdAt,
    );
    const shouldAutoOpen =
      this.shortcutPanelOpen === true ||
      (this.shortcutPanelOpen === null &&
        (Boolean(this.freshlyCreatedToken) ||
          Boolean(this.lastShortcutRunUrl) ||
          (isIos && !hasUsedShortcut)));
    if (shouldAutoOpen) {
      details.open = true;
    }
    details.addEventListener("toggle", () => {
      this.shortcutPanelOpen = details.open;
    });

    const summary = document.createElement("summary");
    summary.textContent = "iOS 快捷指令一键配置（照片 App 分享传实况）";

    const box = document.createElement("div");
    box.className = "moment-studio-shortcut-box";

    const intro = document.createElement("p");
    intro.className = "moment-studio-hint";
    intro.textContent =
      "全自动配置，无需手动搭建步骤或填 Token：先点 ① 安装官方签名快捷指令，再点 ② 自动写入本站地址与授权凭证即可。";
    box.append(intro);

    const shortcutName = MOMENT_SHORTCUT_NAME;
    const shortcutFileUrl = `${window.location.origin}/api/moment/moment-upload.shortcut?v=2`;

    const actions = document.createElement("div");
    actions.className = "moment-studio-shortcut-actions";

    const installLink = document.createElement("a");
    installLink.href = MOMENT_SHORTCUT_ICLOUD_URL;
    installLink.target = "_blank";
    installLink.rel = "noopener noreferrer";
    installLink.className =
      "moment-studio-primary-btn moment-studio-shortcut-btn";
    installLink.textContent = "① 一键跳转安装快捷指令";
    installLink.addEventListener("click", () => {
      this.shortcutPanelOpen = true;
    });

    const autoConfigBtn = document.createElement("button");
    autoConfigBtn.type = "button";
    autoConfigBtn.className =
      "moment-studio-primary-btn moment-studio-shortcut-btn moment-studio-shortcut-btn--secondary";
    autoConfigBtn.textContent = "② 一键自动写入配置（免填 Token）";
    autoConfigBtn.addEventListener("click", async () => {
      this.shortcutPanelOpen = true;
      autoConfigBtn.disabled = true;
      autoConfigBtn.textContent = "正在生成凭证并跳转快捷指令…";
      try {
        const res = await fetch("/api/moment/auth", {
          method: "POST",
          credentials: "same-origin",
          headers: {
            "Content-Type": "application/json",
            "X-Moment-CSRF": csrfToken,
          },
          body: JSON.stringify({
            action: "create-api-token",
            label: "iOS 快捷指令",
          }),
        });
        const data = (await res.json()) as {
          token?: string;
          label?: string;
          message?: string;
        };
        if (!res.ok || !data.token) {
          this.render(data.message || "生成快捷指令凭证失败，请重试。");
          return;
        }
        const setupPayload = JSON.stringify({
          moment_setup: true,
          url: `${window.location.origin}/api/moment/entries`,
          token: data.token,
        });
        const runUrl = `shortcuts://run-shortcut?name=${encodeURIComponent(shortcutName)}&input=text&text=${encodeURIComponent(setupPayload)}`;
        this.freshlyCreatedToken = {
          token: data.token,
          label: data.label ?? "iOS 快捷指令",
        };
        this.lastShortcutRunUrl = runUrl;
        this.statusNotice =
          "已生成专属凭证并自动跳转「快捷指令」写入配置；收到「已自动配置完成」通知后即可在照片 App 点分享直传实况。";
        await this.refreshAuthState();
        this.render();
        window.location.href = runUrl;
      } catch {
        this.render("网络异常，生成快捷指令凭证失败。");
      }
    });

    actions.append(installLink, autoConfigBtn);
    box.append(actions);

    const fallbackRow = document.createElement("div");
    fallbackRow.className = "moment-studio-shortcut-fallback";
    const directDownloadLink = document.createElement("a");
    directDownloadLink.href = shortcutFileUrl;
    directDownloadLink.download = "Moment Upload.shortcut";
    directDownloadLink.className = "moment-studio-link-btn";
    directDownloadLink.textContent = "未自动跳转？点此直接下载 .shortcut 文件";
    fallbackRow.append(directDownloadLink);

    if (this.lastShortcutRunUrl) {
      const retryRunBtn = document.createElement("button");
      retryRunBtn.type = "button";
      retryRunBtn.className = "moment-studio-link-btn";
      retryRunBtn.textContent = "重新唤起自动写入";
      retryRunBtn.addEventListener("click", () => {
        window.location.href = this.lastShortcutRunUrl;
      });
      fallbackRow.append(retryRunBtn);
    }
    box.append(fallbackRow);

    const tokens = state.apiTokens ?? [];
    if (tokens.length > 0) {
      const listLabel = document.createElement("span");
      listLabel.textContent = `已授权的快捷指令凭证（${tokens.length}）：`;
      box.append(listLabel);

      const list = document.createElement("div");
      list.className = "moment-studio-token-list";
      for (const tok of tokens) {
        const row = document.createElement("div");
        row.className = "moment-studio-token-row";
        const meta = document.createElement("span");
        meta.textContent = `${tok.label} (${tok.id.slice(0, 10)})`;
        const revokeBtn = document.createElement("button");
        revokeBtn.type = "button";
        revokeBtn.className =
          "moment-studio-link-btn moment-studio-danger-link";
        revokeBtn.textContent = "吊销";
        revokeBtn.addEventListener("click", async () => {
          await fetch("/api/moment/auth", {
            method: "POST",
            credentials: "same-origin",
            headers: {
              "Content-Type": "application/json",
              "X-Moment-CSRF": csrfToken,
            },
            body: JSON.stringify({ action: "delete-api-token", id: tok.id }),
          });
          await this.refreshAuthState();
          this.render();
        });
        row.append(meta, revokeBtn);
        list.append(row);
      }
      box.append(list);
    }

    details.append(summary, box);
    return details;
  }

  private renderManageEntries(
    container: HTMLElement,
    state: AuthStatusResponse,
  ) {
    const csrfToken = state.csrfToken ?? "";

    if (this.loadingEntries && this.managedEntries === null) {
      const loading = document.createElement("p");
      loading.className = "moment-studio-status";
      loading.textContent = "正在加载已上传照片…";
      container.append(loading);
      return;
    }

    const entries = this.managedEntries ?? [];
    if (entries.length === 0) {
      const empty = document.createElement("p");
      empty.className = "moment-studio-status";
      empty.textContent = "还没有通过网页或快捷指令上传的照片。";
      container.append(empty);
      return;
    }

    const hint = document.createElement("p");
    hint.className = "moment-studio-hint";
    hint.textContent =
      "点击任意照片即可修改标题、拍摄时间、地点、EXIF 参数或补传实况短片；修改后关闭弹窗会自动刷新画廊排序。";
    container.append(hint);

    const list = document.createElement("div");
    list.className = "moment-studio-manage-list";

    for (const item of entries) {
      const row = document.createElement("div");
      row.className = "moment-studio-manage-item";

      if (item.thumbSrc) {
        const thumb = document.createElement("img");
        thumb.className = "moment-studio-manage-thumb";
        thumb.src = item.thumbSrc;
        thumb.alt = item.title;
        thumb.loading = "lazy";
        thumb.decoding = "async";
        row.append(thumb);
      }

      const info = document.createElement("div");
      info.className = "moment-studio-manage-info";

      const titleLine = document.createElement("div");
      titleLine.className = "moment-studio-manage-title-row";
      const titleSpan = document.createElement("span");
      titleSpan.className = "moment-studio-manage-title";
      titleSpan.textContent = item.title;
      titleLine.append(titleSpan);

      if (item.liveVideoSrc) {
        const liveTag = document.createElement("span");
        liveTag.className = "moment-studio-mini-badge";
        liveTag.textContent = "LIVE";
        titleLine.append(liveTag);
      }

      const metaLine = document.createElement("span");
      metaLine.className = "moment-studio-manage-meta";
      metaLine.textContent = [item.displayTimestamp, item.location, item.device]
        .filter(Boolean)
        .join(" · ");

      info.append(titleLine, metaLine);

      const actions = document.createElement("div");
      actions.className = "moment-studio-manage-actions";

      const editBtn = document.createElement("button");
      editBtn.type = "button";
      editBtn.className = "moment-studio-pill-btn";
      editBtn.textContent = "编辑";
      editBtn.addEventListener("click", () => {
        this.editingEntry = item;
        this.selectedLiveVideo = null;
        this.statusNotice = "";
        this.render();
      });

      const delBtn = document.createElement("button");
      delBtn.type = "button";
      delBtn.className = "moment-studio-link-btn moment-studio-danger-link";
      delBtn.textContent = "删除";
      delBtn.addEventListener("click", async () => {
        if (
          typeof window.confirm === "function" &&
          !window.confirm(`确定永久删除「${item.title}」吗？`)
        ) {
          return;
        }
        delBtn.disabled = true;
        const res = await fetch("/api/moment/entries", {
          method: "DELETE",
          credentials: "same-origin",
          headers: {
            "Content-Type": "application/json",
            "X-Moment-CSRF": csrfToken,
          },
          body: JSON.stringify({ id: item.id }),
        });
        if (res.ok) {
          this.hasPendingReload = true;
          this.managedEntries = (this.managedEntries ?? []).filter(
            (e) => e.id !== item.id,
          );
          this.statusNotice = `已删除「${item.title}」`;
          this.render();
        } else {
          delBtn.disabled = false;
          this.render("删除失败，请重试。");
        }
      });

      actions.append(editBtn, delBtn);
      row.append(info, actions);
      list.append(row);
    }

    container.append(list);
  }

  private renderEditEntry(
    container: HTMLElement,
    state: AuthStatusResponse,
    entry: EditableMomentRecord,
  ) {
    const csrfToken = state.csrfToken ?? "";

    // Preview bar + Back to list button
    const bar = document.createElement("div");
    bar.className = "moment-studio-edit-bar";

    if (entry.thumbSrc) {
      const thumb = document.createElement("img");
      thumb.className = "moment-studio-manage-thumb";
      thumb.src = entry.thumbSrc;
      thumb.alt = entry.title;
      bar.append(thumb);
    }

    const barMeta = document.createElement("div");
    barMeta.className = "moment-studio-manage-info";
    const barTitle = document.createElement("span");
    barTitle.className = "moment-studio-manage-title";
    barTitle.textContent = entry.title;
    const barSpecs = document.createElement("span");
    barSpecs.className = "moment-studio-manage-meta";
    barSpecs.textContent = [
      entry.dimensions,
      entry.megapixels,
      entry.fileSize,
      entry.displayTimestamp,
    ]
      .filter(Boolean)
      .join(" · ");
    barMeta.append(barTitle, barSpecs);
    bar.append(barMeta);

    if (!this.openedDirectlyForEdit) {
      const backBtn = document.createElement("button");
      backBtn.type = "button";
      backBtn.className = "moment-studio-pill-btn";
      backBtn.textContent = "← 返回列表";
      backBtn.addEventListener("click", () => {
        this.editingEntry = null;
        this.selectedLiveVideo = null;
        this.statusNotice = "";
        this.render();
      });
      bar.append(backBtn);
    }
    container.append(bar);

    const form = document.createElement("form");
    form.className = "moment-studio-form";

    const makeField = (
      labelText: string,
      name: string,
      value: string,
      type = "text",
      required = false,
      placeholder = "",
    ) => {
      const wrap = document.createElement("label");
      wrap.className = "moment-studio-field";
      const span = document.createElement("span");
      span.textContent = labelText;
      const input = document.createElement("input");
      input.type = type;
      input.name = name;
      input.value = value;
      if (placeholder) input.placeholder = placeholder;
      input.required = required;
      if (type === "datetime-local") input.step = "1";
      wrap.append(span, input);
      return { wrap, input };
    };

    const titleField = makeField("Title *", "title", entry.title, "text", true);
    const takenAtField = makeField(
      "Capture Time (修改后按新时间从上到下重排，最新在最上方)",
      "takenAt",
      toDateTimeLocalValue(entry.takenAtInput),
      "datetime-local",
    );
    const locationField = makeField(
      "Location",
      "location",
      entry.location,
      "text",
      false,
      "e.g. Shanghai · Bund",
    );

    const captionWrap = document.createElement("label");
    captionWrap.className = "moment-studio-field";
    const captionSpan = document.createElement("span");
    captionSpan.textContent = "Caption";
    const captionArea = document.createElement("textarea");
    captionArea.name = "caption";
    captionArea.rows = 2;
    captionArea.value = entry.caption;
    captionWrap.append(captionSpan, captionArea);

    const togglesRow = document.createElement("div");
    togglesRow.className = "moment-studio-toggles";
    const makeCheck = (label: string, name: string, checked: boolean) => {
      const lbl = document.createElement("label");
      lbl.className = "moment-studio-toggle-chip";
      const cb = document.createElement("input");
      cb.type = "checkbox";
      cb.name = name;
      cb.checked = checked;
      const txt = document.createElement("span");
      txt.textContent = label;
      lbl.append(cb, txt);
      return { lbl, cb };
    };
    const featuredToggle = makeCheck("Featured", "featured", entry.featured);
    const liveToggle = makeCheck("LIVE", "livePhoto", entry.livePhoto);
    const hdrToggle = makeCheck("HDR", "hdr", entry.hdr);
    const rawToggle = makeCheck("RAW", "raw", entry.raw);
    togglesRow.append(
      featuredToggle.lbl,
      liveToggle.lbl,
      hdrToggle.lbl,
      rawToggle.lbl,
    );

    // Optional Live Video attach/replace/remove
    const liveRow = document.createElement("div");
    liveRow.className = "moment-studio-live-picker";
    const liveText = document.createElement("span");
    liveText.textContent = entry.liveVideoSrc
      ? "实况短片：已绑定（可替换或移除）"
      : "实况短片：未绑定（可补传 .mov / .mp4）";

    const liveInput = document.createElement("input");
    liveInput.type = "file";
    liveInput.accept = "video/quicktime,video/mp4,.mov,.mp4,.m4v";
    liveInput.className = "moment-sr-only";

    const liveBtns = document.createElement("div");
    liveBtns.className = "moment-studio-live-picker-actions";
    const attachBtn = document.createElement("button");
    attachBtn.type = "button";
    attachBtn.className = "moment-studio-pill-btn";
    attachBtn.textContent = entry.liveVideoSrc
      ? "替换短片"
      : "+ 补传 .mov / .mp4";
    attachBtn.addEventListener("click", () => liveInput.click());
    liveBtns.append(attachBtn);

    let removeExistingLiveVideo = false;
    if (entry.liveVideoSrc) {
      const rmBtn = document.createElement("button");
      rmBtn.type = "button";
      rmBtn.className = "moment-studio-link-btn";
      rmBtn.textContent = "移除短片";
      rmBtn.addEventListener("click", () => {
        removeExistingLiveVideo = true;
        this.selectedLiveVideo = null;
        liveText.textContent = "实况短片：保存后将移除";
        rmBtn.hidden = true;
      });
      liveBtns.append(rmBtn);
    }

    liveInput.addEventListener("change", () => {
      const picked = liveInput.files?.[0];
      if (!picked) return;
      this.selectedLiveVideo = picked;
      removeExistingLiveVideo = false;
      liveText.textContent = `待上传短片：${picked.name} (${formatByteLabel(picked.size)})`;
      liveToggle.cb.checked = true;
    });

    liveRow.append(liveInput, liveText, liveBtns);

    // Collapsible EXIF & Camera Metadata Fields
    const exifDetails = document.createElement("details");
    exifDetails.className = "moment-studio-details";
    const exifSummary = document.createElement("summary");
    exifSummary.textContent = "相机、曝光与画面详情（可手动补全或修改 EXIF）";
    const exifGrid = document.createElement("div");
    exifGrid.className = "moment-studio-grid";

    const albumField = makeField(
      "Album",
      "album",
      entry.album,
      "text",
      false,
      "e.g. Night",
    );
    const deviceField = makeField(
      "Device / Camera",
      "device",
      entry.device,
      "text",
      false,
      "Apple iPhone 17 Pro",
    );
    const lensField = makeField(
      "Lens",
      "lens",
      entry.lens,
      "text",
      false,
      "Main Camera — 24 mm ƒ/1.78",
    );
    const isoField = makeField(
      "ISO",
      "iso",
      entry.iso,
      "text",
      false,
      "ISO 64",
    );
    const focalField = makeField(
      "Focal Length",
      "focalLength",
      entry.focalLength,
      "text",
      false,
      "24 mm",
    );
    const evField = makeField("EV", "ev", entry.ev, "text", false, "0 ev");
    const apertureField = makeField(
      "Aperture",
      "aperture",
      entry.aperture,
      "text",
      false,
      "ƒ/1.78",
    );
    const shutterField = makeField(
      "Shutter",
      "shutter",
      entry.shutter,
      "text",
      false,
      "1/125 s",
    );
    const modeField = makeField(
      "Mode Badge",
      "mode",
      entry.mode,
      "text",
      false,
      "e.g. Night Mode",
    );
    const formatField = makeField(
      "Format",
      "format",
      entry.format,
      "text",
      false,
      "HEIF / JPEG",
    );
    const colorSpaceField = makeField(
      "Color Space",
      "colorSpace",
      entry.colorSpace,
      "text",
      false,
      "Display P3",
    );
    const coordsField = makeField(
      "Coordinates",
      "coordinates",
      entry.coordinates,
      "text",
      false,
      "31.2304° N, 121.4737° E",
    );
    const altitudeField = makeField(
      "Altitude",
      "altitude",
      entry.altitude,
      "text",
      false,
      "15 m",
    );

    exifGrid.append(
      albumField.wrap,
      deviceField.wrap,
      lensField.wrap,
      isoField.wrap,
      focalField.wrap,
      evField.wrap,
      apertureField.wrap,
      shutterField.wrap,
      modeField.wrap,
      formatField.wrap,
      colorSpaceField.wrap,
      coordsField.wrap,
      altitudeField.wrap,
    );
    exifDetails.append(exifSummary, exifGrid);

    const saveBtn = document.createElement("button");
    saveBtn.type = "submit";
    saveBtn.className = "moment-studio-primary-btn";
    saveBtn.textContent = "保存修改";

    form.append(
      titleField.wrap,
      takenAtField.wrap,
      locationField.wrap,
      captionWrap,
      togglesRow,
      liveRow,
      exifDetails,
      saveBtn,
    );

    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      saveBtn.disabled = true;
      saveBtn.textContent = "正在保存…";

      try {
        const formattedTaken = fromDateTimeLocalValue(takenAtField.input.value);
        let res: Response;

        if (this.selectedLiveVideo) {
          const patchForm = new FormData();
          patchForm.set("id", entry.id);
          patchForm.set("title", titleField.input.value.trim());
          if (formattedTaken) patchForm.set("takenAt", formattedTaken);
          patchForm.set("location", locationField.input.value.trim());
          patchForm.set("album", albumField.input.value.trim());
          patchForm.set("caption", captionArea.value.trim());
          patchForm.set("device", deviceField.input.value.trim());
          patchForm.set("lens", lensField.input.value.trim());
          patchForm.set("iso", isoField.input.value.trim());
          patchForm.set("focalLength", focalField.input.value.trim());
          patchForm.set("ev", evField.input.value.trim());
          patchForm.set("aperture", apertureField.input.value.trim());
          patchForm.set("shutter", shutterField.input.value.trim());
          patchForm.set("mode", modeField.input.value.trim());
          patchForm.set("format", formatField.input.value.trim());
          patchForm.set("colorSpace", colorSpaceField.input.value.trim());
          patchForm.set("coordinates", coordsField.input.value.trim());
          patchForm.set("altitude", altitudeField.input.value.trim());
          patchForm.set(
            "featured",
            featuredToggle.cb.checked ? "true" : "false",
          );
          patchForm.set("hdr", hdrToggle.cb.checked ? "true" : "false");
          patchForm.set("raw", rawToggle.cb.checked ? "true" : "false");
          patchForm.set("livePhoto", "true");
          patchForm.set("liveVideo", this.selectedLiveVideo);
          res = await fetch("/api/moment/entries", {
            method: "PATCH",
            credentials: "same-origin",
            headers: { "X-Moment-CSRF": csrfToken },
            body: patchForm,
          });
        } else {
          res = await fetch("/api/moment/entries", {
            method: "PATCH",
            credentials: "same-origin",
            headers: {
              "Content-Type": "application/json",
              "X-Moment-CSRF": csrfToken,
            },
            body: JSON.stringify({
              id: entry.id,
              title: titleField.input.value.trim(),
              takenAt: formattedTaken,
              location: locationField.input.value.trim(),
              album: albumField.input.value.trim(),
              caption: captionArea.value.trim(),
              device: deviceField.input.value.trim(),
              lens: lensField.input.value.trim(),
              iso: isoField.input.value.trim(),
              focalLength: focalField.input.value.trim(),
              ev: evField.input.value.trim(),
              aperture: apertureField.input.value.trim(),
              shutter: shutterField.input.value.trim(),
              mode: modeField.input.value.trim(),
              format: formatField.input.value.trim(),
              colorSpace: colorSpaceField.input.value.trim(),
              coordinates: coordsField.input.value.trim(),
              altitude: altitudeField.input.value.trim(),
              featured: featuredToggle.cb.checked,
              hdr: hdrToggle.cb.checked,
              raw: rawToggle.cb.checked,
              livePhoto: liveToggle.cb.checked,
              removeLiveVideo: removeExistingLiveVideo,
            }),
          });
        }

        const payload = (await res.json()) as {
          message?: string;
          entry?: EditableMomentRecord;
        };
        if (!res.ok) {
          saveBtn.disabled = false;
          saveBtn.textContent = "保存修改";
          this.render(payload.message || "Update failed.");
          return;
        }

        if (this.openedDirectlyForEdit) {
          this.hasPendingReload = false;
          this.close();
          window.location.assign("/moment/");
          return;
        }

        this.hasPendingReload = true;
        this.selectedLiveVideo = null;
        this.editingEntry = null;
        await this.fetchManagedEntries();
        this.statusNotice = `已保存「${payload.entry?.title ?? titleField.input.value.trim()}」`;
        this.render();
      } catch (error) {
        saveBtn.disabled = false;
        saveBtn.textContent = "保存修改";
        this.render(
          error instanceof Error
            ? error.message
            : "Network error during update.",
        );
      }
    });

    container.append(form);

    // Quick delete action at bottom of edit view
    const footer = document.createElement("footer");
    footer.className = "moment-studio-footer";
    const idMeta = document.createElement("span");
    idMeta.textContent = `ID: ${entry.id.slice(0, 14)}…`;
    const delBtn = document.createElement("button");
    delBtn.type = "button";
    delBtn.className = "moment-studio-link-btn moment-studio-danger-link";
    delBtn.textContent = "永久删除这张照片";
    delBtn.addEventListener("click", async () => {
      if (
        typeof window.confirm === "function" &&
        !window.confirm(`确定永久删除「${entry.title}」吗？`)
      ) {
        return;
      }
      delBtn.disabled = true;
      const res = await fetch("/api/moment/entries", {
        method: "DELETE",
        credentials: "same-origin",
        headers: {
          "Content-Type": "application/json",
          "X-Moment-CSRF": csrfToken,
        },
        body: JSON.stringify({ id: entry.id }),
      });
      if (res.ok) {
        if (this.openedDirectlyForEdit) {
          this.hasPendingReload = false;
          this.close();
          window.location.assign("/moment/");
          return;
        }
        this.hasPendingReload = true;
        this.editingEntry = null;
        await this.fetchManagedEntries();
        this.statusNotice = `已删除「${entry.title}」`;
        this.render();
      } else {
        delBtn.disabled = false;
        this.render("删除失败，请重试。");
      }
    });
    footer.append(idMeta, delBtn);
    container.append(footer);
  }
}
