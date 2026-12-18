import * as vscode from "vscode";

/**
 * Minimal structural types for the parts of the Code for IBM i API we use.
 * Declared locally (instead of importing @halcyontech/vscode-ibmi-types at runtime)
 * so the extension tolerates small API differences between Code for IBM i versions.
 */
export interface C4iConnection {
  currentHost: string;
  currentUser: string;
  currentConnectionName?: string;
  runSQL(statements: string, options?: { bindings?: unknown[] }): Promise<Record<string, unknown>[]>;
  /** Runs a CL command (Code for IBM i 2.x+); messages come back in data. */
  runCL?(command: string): Promise<{ success: boolean; data: { id?: string; text?: string }[] }>;
  getConfig?(): {
    debugPort?: string | number;
    debugIgnoreCertificateErrors?: boolean;
    debugEnableDebugTracing?: boolean;
  } | undefined;
}

interface C4iApi {
  instance: {
    getConnection(): C4iConnection | undefined;
    subscribe?(context: vscode.ExtensionContext, event: string, name: string, func: Function, transient?: boolean): void;
    onEvent?(event: string, func: Function): void;
  };
}

export const CODE_FOR_IBMI_ID = "halcyontechltd.code-for-ibmi";
export const IBMI_DEBUG_ID = "IBM.ibmidebug";

export async function getConnection(): Promise<C4iConnection | undefined> {
  const ext = vscode.extensions.getExtension<C4iApi>(CODE_FOR_IBMI_ID);
  if (!ext) return undefined;
  const api = ext.isActive ? ext.exports : await ext.activate();
  try {
    return api?.instance?.getConnection() ?? undefined;
  } catch {
    return undefined;
  }
}

/** Calls func when Code for IBM i connects or disconnects. */
export async function onConnectionChange(context: vscode.ExtensionContext, func: () => void) {
  const ext = vscode.extensions.getExtension<C4iApi>(CODE_FOR_IBMI_ID);
  if (!ext) return;
  const api = ext.isActive ? ext.exports : await ext.activate();
  const instance = api?.instance;
  if (!instance) return;
  for (const event of ["connected", "disconnected"]) {
    if (typeof instance.subscribe === "function") {
      instance.subscribe(context, event, `Job Debug: ${event}`, func);
    } else if (typeof instance.onEvent === "function") {
      instance.onEvent(event, func);
    }
  }
}

/** Runs a CL command and throws with the IBM i messages when it fails. */
export async function runCL(connection: C4iConnection, command: string): Promise<void> {
  if (typeof connection.runCL === "function") {
    const result = await connection.runCL(command);
    if (!result.success) {
      const messages = result.data.map(m => `${m.id ?? ""} ${m.text ?? ""}`.trim()).filter(Boolean);
      throw new Error(messages.join("\n") || `${command} failed.`);
    }
    return;
  }
  await connection.runSQL(`CALL QSYS2.QCMDEXC(?)`, { bindings: [command] });
}

/** Debug settings of the Code for IBM i connection (the same ones its batch debug uses). */
export function debugSettings(connection: C4iConnection) {
  let config: ReturnType<NonNullable<C4iConnection["getConfig"]>>;
  try {
    config = connection.getConfig?.();
  } catch {
    config = undefined;
  }
  return {
    port: Number(config?.debugPort || 8005),
    ignoreCertificateErrors: config?.debugIgnoreCertificateErrors === true,
    trace: config?.debugEnableDebugTracing === true,
  };
}

/** Whether the Debug Server (QB5ROUTER) and the Debug Service (QDBGSRV) are running. */
export async function debugEngineStatus(connection: C4iConnection): Promise<{ server: boolean; service: boolean } | undefined> {
  try {
    const rows = await connection.runSQL([
      `SELECT 'SERVER' AS TYPE FROM TABLE(QSYS2.ACTIVE_JOB_INFO(JOB_NAME_FILTER => 'QB5ROUTER', DETAILED_INFO => 'NONE')) A`,
      `UNION ALL`,
      `SELECT 'SERVICE' AS TYPE FROM TABLE(QSYS2.ACTIVE_JOB_INFO(JOB_NAME_FILTER => 'QP0ZSP*', DETAILED_INFO => 'NONE')) B WHERE JOB_USER = 'QDBGSRV'`,
    ].join("\n"));
    return {
      server: rows.some(r => r.TYPE === "SERVER"),
      service: rows.some(r => r.TYPE === "SERVICE"),
    };
  } catch {
    return undefined; // Could not check; let the debugger report the problem.
  }
}
