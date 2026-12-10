// SPDX-License-Identifier: AGPL-3.0-or-later
// IDGRAM profile storage for the public demo (SNS layer).
// Profiles are SNS-specific data: the on-chain CAWDBProtocol implements the
// caw.is specification and intentionally carries no profile information.
// Each SNS stores profiles itself; the demo keeps them in this browser.
// Storage keys keep the former 'iidam.' prefix so saved demo data survives the rename.
export const PROFILE_KEY_PREFIX = 'iidam.profile.v1:';
const AVATAR_CID = /^b[a-z2-7]{58}$/;
export function validateProfile(input) {
  if (!input || typeof input !== 'object') throw new Error('プロフィールが正しくありません。');
  const name = input.name ?? '';
  const bio = input.bio ?? '';
  const avatarCid = input.avatarCid ?? null;
  if (typeof name !== 'string' || [...name].length > 50 ||
      /[\u0000-\u001f\u007f]/u.test(name)) {
    throw new Error('表示名は50文字以内で入力してください。');
  }
  if (typeof bio !== 'string' || [...bio].length > 280 ||
      /[\u0000-\u0008\u000b-\u001f\u007f]/u.test(bio)) {
    throw new Error('自己紹介は280文字以内で入力してください。');
  }
  if (avatarCid !== null && (typeof avatarCid !== 'string' || !AVATAR_CID.test(avatarCid))) {
    throw new Error('アイコンの写真をもう一度選んでください。');
  }
  return { name, bio, avatarCid };
}
export function createProfileStore({ storage }) {
  const keyOf = (accountKey) => PROFILE_KEY_PREFIX + accountKey;
  return {
    load(accountKey) {
      try {
        const raw = storage.getItem(keyOf(accountKey));
        if (!raw) return null;
        return validateProfile(JSON.parse(raw));
      } catch { return null; }
    },
    save(accountKey, profile) {
      const checked = validateProfile(profile);
      try {
        storage.setItem(keyOf(accountKey), JSON.stringify(checked));
        return true;
      } catch { return false; }
    },
    clear(accountKey) {
      try { storage.removeItem(keyOf(accountKey)); } catch { /* unavailable storage */ }
    }
  };
}
