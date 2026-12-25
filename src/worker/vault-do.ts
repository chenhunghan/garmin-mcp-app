/**
 * The vault as a Durable Object (SQLite storage): "owner" (the owner, and what
 * the server shares), "member:<id>" (a household member) and "keyring" (the
 * generated encryption key). One class, so wrangler.jsonc never changes.
 */
import { DurableObject } from "cloudflare:workers";
import type { MfaState } from "garmin-connect";
import type { Settings } from "../deps.js";
import { randomKeyHex } from "./crypto.js";
import { encryptionKey, type Env } from "./env.js";
import type { SignedIn } from "./signin.js";
import { Vault, type SignInTransaction, type Tokens } from "./vault.js";

export class GarminVault extends DurableObject<Env> {
  private vault: Vault;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.vault = new Vault(ctx.storage, {
      passphrase: env.OWNER_PASSPHRASE,
      encryptionKey: () => encryptionKey(env),
    });
  }

  /** "keyring" only: the generated encryption key, created on first use. */
  async generatedKey(): Promise<string> {
    // Storage calls hold other events back (input gate): two first requests get one key
    let key = await this.ctx.storage.get<string>("generated-key");
    if (!key) {
      key = randomKeyHex();
      await this.ctx.storage.put("generated-key", key);
    }
    return key;
  }

  checkInvite(code: string, client: string) {
    return this.vault.checkInvite(code, client);
  }
  getOwner() {
    return this.vault.getOwner();
  }
  getName() {
    return this.vault.getName();
  }
  wipe() {
    return this.vault.wipe();
  }
  createInvite() {
    return this.vault.createInvite();
  }
  listInvites() {
    return this.vault.listInvites();
  }
  cancelInvite(id: string) {
    return this.vault.cancelInvite(id);
  }
  findInvite(code: string) {
    return this.vault.findInvite(code);
  }
  joinWithInvite(code: string, garminId: string, name?: string) {
    return this.vault.joinWithInvite(code, garminId, name);
  }
  onlyOwner() {
    return this.vault.onlyOwner();
  }
  listMembers() {
    return this.vault.listMembers();
  }
  getMember(id: string) {
    return this.vault.getMember(id);
  }
  findMemberByGarmin(garminId: string) {
    return this.vault.findMemberByGarmin(garminId);
  }
  renameMember(id: string, name: string) {
    return this.vault.renameMember(id, name);
  }
  removeMember(id: string) {
    return this.vault.removeMember(id);
  }
  createSession() {
    return this.vault.createSession();
  }
  checkSession(secret: string) {
    return this.vault.checkSession(secret);
  }
  endSession(secret: string) {
    return this.vault.endSession(secret);
  }

  checkPassphrase(input: string, client: string) {
    return this.vault.checkPassphrase(input, client);
  }
  rateLimit(bucket: string, limit: number, windowMs: number) {
    return this.vault.rateLimit(bucket, limit, windowMs);
  }
  reserveGarminLogin(signIn: string, from: "known" | "open", linkNonce?: string) {
    return this.vault.reserveGarminLogin(signIn, from, linkNonce);
  }
  loadTokens() {
    return this.vault.loadTokens();
  }
  freshTokens() {
    return this.vault.freshTokens();
  }
  saveRefreshedTokens(tokens: Tokens) {
    return this.vault.saveRefreshedTokens(tokens);
  }
  clearTokens() {
    return this.vault.clearTokens();
  }
  keepAccount(signedIn: SignedIn) {
    return this.vault.keepAccount(signedIn);
  }
  moveTo(account: NonNullable<SignInTransaction["switchTo"]>) {
    return this.vault.moveTo(account);
  }
  ownerGrantStands(by?: string) {
    return this.vault.ownerGrantStands(by);
  }
  endOldGrants() {
    return this.vault.endOldGrants();
  }
  getSettings() {
    return this.vault.getSettings();
  }
  updateSettings(patch: Partial<Settings>) {
    return this.vault.updateSettings(patch);
  }
  getTimeZone() {
    return this.vault.getTimeZone();
  }
  setTimeZone(timeZone: string) {
    return this.vault.setTimeZone(timeZone);
  }
  getLatest() {
    return this.vault.getLatest();
  }
  setLatest(version: string) {
    return this.vault.setLatest(version);
  }
  putSignIn(id: string, tx: SignInTransaction) {
    return this.vault.putSignIn(id, tx);
  }
  updateSignIn(id: string, tx: SignInTransaction) {
    return this.vault.updateSignIn(id, tx);
  }
  getSignIn(id: string) {
    return this.vault.getSignIn(id);
  }
  deleteSignIn(id: string, loaded?: SignInTransaction) {
    return this.vault.deleteSignIn(id, loaded);
  }
  putAppMfa(state: MfaState) {
    return this.vault.putAppMfa(state);
  }
  getAppMfa() {
    return this.vault.getAppMfa();
  }
  clearAppMfa() {
    return this.vault.clearAppMfa();
  }
  issueLinkNonce() {
    return this.vault.issueLinkNonce();
  }
  peekLinkNonce(nonce: string) {
    return this.vault.peekLinkNonce(nonce);
  }
  claimLinkNonce(nonce: string, by: string) {
    return this.vault.claimLinkNonce(nonce, by);
  }
  releaseLinkNonce(nonce: string, by: string) {
    return this.vault.releaseLinkNonce(nonce, by);
  }
  consumeLinkNonce(nonce: string) {
    return this.vault.consumeLinkNonce(nonce);
  }
  issueLoginKey() {
    return this.vault.issueLoginKey();
  }
  decryptWithLoginKey(ciphertext: string) {
    return this.vault.decryptWithLoginKey(ciphertext);
  }
}
