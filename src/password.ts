import * as vscode from "vscode";

const SECRET_PREFIX = "jobDebug.password:";

/**
 * Password for the IBM i Debug Service. Code for IBM i does not share the connection password
 * with other extensions, so it is asked once and kept in VS Code's SecretStorage
 * (OS credential manager), never in settings or on the IBM i.
 */
export class PasswordStore {
  /** Passwords used in this VS Code session (also when remembering is off). */
  private readonly session = new Map<string, string>();

  constructor(private readonly context: vscode.ExtensionContext) {}

  private key(host: string, user: string) {
    return `${host.toLowerCase()}|${user.toUpperCase()}`;
  }

  private remember(): boolean {
    return vscode.workspace.getConfiguration("jobDebug").get<boolean>("rememberPassword", true);
  }

  async get(host: string, user: string): Promise<string | undefined> {
    const key = this.key(host, user);
    const cached = this.session.get(key);
    if (cached) return cached;
    if (!this.remember()) return undefined;
    const stored = await this.context.secrets.get(SECRET_PREFIX + key);
    if (stored) this.session.set(key, stored);
    return stored;
  }

  async ask(host: string, user: string, retry = false): Promise<string | undefined> {
    const password = await vscode.window.showInputBox({
      title: "Job Debug for IBM i",
      prompt: (retry ? "The debug session did not start. " : "") +
        `Password of ${user.toUpperCase()} on ${host} for the IBM i Debug Service` +
        (this.remember() ? " (saved in VS Code's secret storage)" : ""),
      password: true,
      ignoreFocusOut: true,
    });
    if (!password) return undefined;
    const key = this.key(host, user);
    this.session.set(key, password);
    if (this.remember()) await this.context.secrets.store(SECRET_PREFIX + key, password);
    return password;
  }

  async forget(host: string, user: string) {
    const key = this.key(host, user);
    this.session.delete(key);
    await this.context.secrets.delete(SECRET_PREFIX + key);
  }
}
