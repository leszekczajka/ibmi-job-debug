import * as vscode from "vscode";

const SECRET_PREFIX = "jobDebug.password:";

/**
 * Password for the IBM i Debug Service.
 *
 * First choice: the Code for IBM i connection password, through its `code-for-ibmi.getPassword`
 * command. Code for IBM i asks the user once per connection to allow this extension access.
 * Fallback (access denied, or a Code for IBM i without that command): our own copy, asked once and
 * kept in VS Code's SecretStorage (OS credential manager), never in settings or on the IBM i.
 */
export class PasswordStore {
  /** Passwords used in this VS Code session (also when remembering is off). */
  private readonly session = new Map<string, string>();
  /** Hosts where Code for IBM i did not give the password in this session: not asked again. */
  private readonly noConnectionPassword = new Set<string>();

  constructor(private readonly context: vscode.ExtensionContext) {}

  private key(host: string, user: string) {
    return `${host.toLowerCase()}|${user.toUpperCase()}`;
  }

  private remember(): boolean {
    return vscode.workspace.getConfiguration("jobDebug").get<boolean>("rememberPassword", true);
  }

  /**
   * The Code for IBM i connection password, if the user allows this extension to use it.
   * Undefined when it is denied or not available; then the stored or asked password is used.
   */
  async fromConnection(host: string, user: string): Promise<string | undefined> {
    const key = this.key(host, user);
    if (this.noConnectionPassword.has(key)) return undefined;
    try {
      const password = await vscode.commands.executeCommand<string | undefined>(
        "code-for-ibmi.getPassword",
        this.context.extension.id,
        `Password for user profile ${user.toUpperCase()} is needed to attach the IBM i debugger to a running job.`,
      );
      if (typeof password === "string" && password) return password;
    } catch {
      // Denied too often, not connected, or a Code for IBM i without this command.
    }
    this.noConnectionPassword.add(key);
    return undefined;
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
