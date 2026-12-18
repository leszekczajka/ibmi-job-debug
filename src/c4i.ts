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
  getConfig?(): {
    debugPort?: string | number;
    debugIgnoreCertificateErrors?: boolean;
    debugEnableDebugTracing?: boolean;
  } | undefined;
}

interface C4iApi {
  instance: {
    getConnection(): C4iConnection | undefined;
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
