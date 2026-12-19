import { describe, test, expect, vi, beforeEach } from "vitest";

const signOutMock = vi.fn(() => Promise.resolve());
vi.mock("firebase/auth", () => ({
  signInWithPopup: vi.fn(),
  signOut: (...args) => signOutMock(...args),
  onAuthStateChanged: vi.fn(),
  reauthenticateWithPopup: vi.fn(),
}));
vi.mock("firebase/firestore", () => ({
  doc: vi.fn(),
  getDoc: vi.fn(),
  setDoc: vi.fn(),
  deleteDoc: vi.fn(),
  collection: vi.fn(),
  onSnapshot: vi.fn(),
  orderBy: vi.fn(),
  query: vi.fn(),
  serverTimestamp: vi.fn(),
}));
vi.mock("../firebase.js", () => ({ auth: {}, db: {}, googleProvider: {} }));

const limpiarLogsMock = vi.fn();
const limpiarImagenesMock = vi.fn();
vi.mock("../helpers/debugLog.js", () => ({
  limpiarLogs: (...args) => limpiarLogsMock(...args),
  limpiarImagenes: (...args) => limpiarImagenesMock(...args),
}));

const { signOutUser } = await import("./auth.js");

beforeEach(() => {
  signOutMock.mockClear();
  limpiarLogsMock.mockClear();
  limpiarImagenesMock.mockClear();
});

describe("signOutUser", () => {
  test("limpia los logs y las imágenes de diagnóstico, y cierra la sesión", async () => {
    await signOutUser();

    expect(limpiarLogsMock).toHaveBeenCalledTimes(1);
    expect(limpiarImagenesMock).toHaveBeenCalledTimes(1);
    expect(signOutMock).toHaveBeenCalledTimes(1);
  });
});
