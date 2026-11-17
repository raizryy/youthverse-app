import {
  initializeTestEnvironment,
  assertFails,
  assertSucceeds,
} from "@firebase/rules-unit-testing";
import { test, before, after, beforeEach } from "node:test";
import fs from "node:fs";

let testEnv;
const PROJECT_ID = process.env.GCP_PROJECT || "demo-no-project";
const ALICE_UID = "alice_123";
const BOB_UID = "bob_456";
const ADMIN_UID = "R5idvX3ZhUUieWCi0mYFCESwPSA3";
const ADMIN_EMAIL = "lwin09528@gmail.com";
const ADMIN_CLAIMS = { email: ADMIN_EMAIL, admin: true, role: "admin" };

async function seedAdminUsernameDoc() {
  await testEnv.withSecurityRulesDisabled(async (context) => {
    await context.firestore().collection("usernames").doc("aizel").set({
      username: "Aizel",
      usernameLower: "aizel",
      uid: ADMIN_UID,
      createdAt: new Date(),
    });
  });
}

const [emulatorHost, emulatorPortStr] = (process.env.FIRESTORE_EMULATOR_HOST || "127.0.0.1:8085").split(":");
const emulatorPort = parseInt(emulatorPortStr, 10);

before(async () => {
  const rules = fs.readFileSync("./firestore.rules", "utf8");
  testEnv = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: {
      rules,
      host: emulatorHost,
      port: emulatorPort,
    },
  });
});

after(async () => {
  if (testEnv) {
    await testEnv.cleanup();
  }
});

beforeEach(async () => {
  if (testEnv) {
    await testEnv.clearFirestore();
  }
});

test("Unauthenticated user: cannot read users or library", async () => {
  const unauthDb = testEnv.unauthenticatedContext().firestore();
  await assertFails(unauthDb.collection("users").doc(ALICE_UID).get());
  await assertFails(unauthDb.collection("users").doc(ALICE_UID).collection("library").get());
});

test("Authenticated user: cannot read another user's library", async () => {
  await testEnv.withSecurityRulesDisabled(async (context) => {
    await context.firestore().collection("users").doc(BOB_UID).collection("library").doc("book1").set({
      contentId: "book1",
      userId: BOB_UID,
      status: "READING",
      createdAt: new Date(),
    });
  });

  const aliceDb = testEnv.authenticatedContext(ALICE_UID).firestore();
  await assertFails(aliceDb.collection("users").doc(BOB_UID).collection("library").doc("book1").get());
});

test("Authenticated user: can read and write their own library entry", async () => {
  const aliceDb = testEnv.authenticatedContext(ALICE_UID).firestore();
  await assertSucceeds(
    aliceDb.collection("users").doc(ALICE_UID).collection("library").doc("book1").set({
      contentId: "book1",
      userId: ALICE_UID,
      status: "READING",
      createdAt: new Date(),
    })
  );
  await assertSucceeds(aliceDb.collection("users").doc(ALICE_UID).collection("library").doc("book1").get());
});

test("Ordinary user: cannot create content (admin only)", async () => {
  const aliceDb = testEnv.authenticatedContext(ALICE_UID, { email: "alice@example.com" }).firestore();
  await assertFails(
    aliceDb.collection("content").doc("novel1").set({
      title: "Heroic Tale",
      author: "Renowned Author",
      contentType: "NOVEL",
      published: true,
      createdAt: new Date(),
    })
  );
});

test("Authorized admin with matching UID, email, custom claims, and /usernames/aizel can create content", async () => {
  await seedAdminUsernameDoc();
  const adminDb = testEnv.authenticatedContext(ADMIN_UID, ADMIN_CLAIMS).firestore();

  await assertSucceeds(
    adminDb.collection("content").doc("novel1").set({
      title: "Heroic Tale",
      author: "Renowned Author",
      contentType: "NOVEL",
      published: true,
      createdAt: new Date(),
    })
  );
});

test("Public user: can read published content, but cannot read unpublished content if non-admin", async () => {
  await testEnv.withSecurityRulesDisabled(async (context) => {
    await context.firestore().collection("content").doc("published_novel").set({
      title: "Published Book",
      author: "Author A",
      contentType: "NOVEL",
      published: true,
      createdAt: new Date(),
    });
    await context.firestore().collection("content").doc("draft_novel").set({
      title: "Draft Book",
      author: "Author B",
      contentType: "NOVEL",
      published: false,
      visibility: true,
      createdAt: new Date(),
    });
    await context.firestore().collection("content").doc("hidden_novel").set({
      title: "Hidden Book",
      author: "Author C",
      contentType: "NOVEL",
      published: true,
      visibility: false,
      createdAt: new Date(),
    });
  });

  const aliceDb = testEnv.authenticatedContext(ALICE_UID).firestore();
  await testEnv.withSecurityRulesDisabled(async (context) => {
    await context.firestore().collection("content").doc("published_novel").update({ visibility: true });
  });
  await assertSucceeds(aliceDb.collection("content").doc("published_novel").get());
  await assertFails(aliceDb.collection("content").doc("draft_novel").get());
  await assertFails(aliceDb.collection("content").doc("hidden_novel").get());
});


test("Email alone does not grant administrator privileges", async () => {
  const emailOnlyDb = testEnv.authenticatedContext("email_only_admin", {
    email: "lwin09528@gmail.com", email_verified: true,
  }).firestore();
  await assertFails(emailOnlyDb.collection("content").doc("forbidden").set({
    title: "Forbidden", author: "Author", contentType: "NOVEL",
    published: true, visibility: true, createdAt: new Date(),
  }));
});

test("Authorized admin can read unpublished content", async () => {
  await seedAdminUsernameDoc();
  await testEnv.withSecurityRulesDisabled(async (context) => {
    await context.firestore().collection("content").doc("draft").set({
      title: "Draft", author: "Author", contentType: "NOVEL",
      published: false, visibility: true, createdAt: new Date(),
    });
  });
  const adminDb = testEnv.authenticatedContext(ADMIN_UID, ADMIN_CLAIMS).firestore();
  await assertSucceeds(adminDb.collection("content").doc("draft").get());
});


test("Ordinary user cannot read comments or reviews attached to unpublished content", async () => {
  await testEnv.withSecurityRulesDisabled(async (context) => {
    const db = context.firestore();
    await db.collection("content").doc("draft_social").set({
      title: "Draft", author: "Author", contentType: "NOVEL",
      published: false, visibility: true, createdAt: new Date(),
    });
    await db.collection("comments").doc("draft_comment").set({
      contentId: "draft_social", userId: ALICE_UID, userName: "Alice",
      text: "Private draft comment", createdAt: new Date(),
    });
    await db.collection("reviews").doc("draft_review").set({
      contentId: "draft_social", userId: ALICE_UID, userName: "Alice",
      rating: 5, createdAt: new Date(),
    });
  });
  const aliceDb = testEnv.authenticatedContext(ALICE_UID).firestore();
  await assertFails(aliceDb.collection("comments").doc("draft_comment").get());
  await assertFails(aliceDb.collection("reviews").doc("draft_review").get());
});

test("Ordinary user cannot add a comment to unpublished content", async () => {
  await testEnv.withSecurityRulesDisabled(async (context) => {
    await context.firestore().collection("content").doc("draft_social").set({
      title: "Draft", author: "Author", contentType: "NOVEL",
      published: false, visibility: true, createdAt: new Date(),
    });
  });
  const aliceDb = testEnv.authenticatedContext(ALICE_UID).firestore();
  await assertFails(aliceDb.collection("comments").add({
    contentId: "draft_social", userId: ALICE_UID, userName: "Alice",
    text: "Should be blocked", createdAt: new Date(),
  }));
});


test("Ordinary user can comment on published and visible content", async () => {
  await testEnv.withSecurityRulesDisabled(async (context) => {
    await context.firestore().collection("content").doc("published_social").set({
      title: "Published", author: "Author", contentType: "NOVEL",
      published: true, visibility: true, createdAt: new Date(),
    });
  });
  const aliceDb = testEnv.authenticatedContext(ALICE_UID).firestore();
  await assertSucceeds(aliceDb.collection("comments").add({
    contentId: "published_social", userId: ALICE_UID, userName: "Alice",
    text: "A permitted comment", createdAt: new Date(),
  }));
});


test("Even an admin client cannot directly delete content documents", async () => {
  await seedAdminUsernameDoc();
  await testEnv.withSecurityRulesDisabled(async (context) => {
    await context.firestore().collection("content").doc("cascade_target").set({
      title: "Cascade target", author: "Author", contentType: "NOVEL",
      published: false, visibility: false, createdAt: new Date(),
    });
  });
  const adminDb = testEnv.authenticatedContext(ADMIN_UID, ADMIN_CLAIMS).firestore();
  await assertFails(adminDb.collection("content").doc("cascade_target").delete());
});


test("A user cannot directly delete their profile and orphan nested data", async () => {
  await testEnv.withSecurityRulesDisabled(async (context) => {
    await context.firestore().collection("users").doc(ALICE_UID).set({
      uid: ALICE_UID, email: "alice@example.com", role: "USER", createdAt: new Date(),
    });
  });
  const aliceDb = testEnv.authenticatedContext(ALICE_UID).firestore();
  await assertFails(aliceDb.collection("users").doc(ALICE_UID).delete());
});

test("User can create their own profile with role USER and valid provider, but cannot self-assign ADMIN", async () => {
  const aliceDb = testEnv.authenticatedContext(ALICE_UID, { email: "alice@example.com" }).firestore();
  await assertSucceeds(
    aliceDb.collection("users").doc(ALICE_UID).set({
      uid: ALICE_UID,
      email: "alice@example.com",
      displayName: "Alice",
      photoUrl: "",
      provider: "password",
      role: "USER",
      preferredLanguage: "en",
      createdAt: new Date(),
      updatedAt: new Date(),
    })
  );

  const bobDb = testEnv.authenticatedContext(BOB_UID, { email: "bob@example.com" }).firestore();
  await assertFails(
    bobDb.collection("users").doc(BOB_UID).set({
      uid: BOB_UID,
      email: "bob@example.com",
      provider: "password",
      role: "ADMIN",
      createdAt: new Date(),
    })
  );
  await assertFails(
    bobDb.collection("users").doc(BOB_UID).set({
      uid: BOB_UID,
      email: "bob@example.com",
      provider: "invalid_provider",
      role: "USER",
      createdAt: new Date(),
    })
  );
});

test("Existing ADMIN profile can update allowed metadata without failing isValidUserProfile, while USER cannot escalate role", async () => {
  const adminUserUid = "legacy_admin_uid";
  await testEnv.withSecurityRulesDisabled(async (context) => {
    await context.firestore().collection("users").doc(adminUserUid).set({
      uid: adminUserUid,
      email: "lwin09528@gmail.com",
      displayName: "Admin",
      role: "ADMIN",
      preferredLanguage: "my",
      createdAt: new Date(),
    });
    await context.firestore().collection("users").doc(ALICE_UID).set({
      uid: ALICE_UID,
      email: "alice@example.com",
      role: "USER",
      preferredLanguage: "my",
      createdAt: new Date(),
    });
  });

  const legacyAdminDb = testEnv.authenticatedContext(adminUserUid, { email: "lwin09528@gmail.com" }).firestore();
  await assertSucceeds(
    legacyAdminDb.collection("users").doc(adminUserUid).update({
      provider: "password",
      preferredLanguage: "en",
      updatedAt: new Date(),
    })
  );

  const aliceDb = testEnv.authenticatedContext(ALICE_UID).firestore();
  await assertFails(
    aliceDb.collection("users").doc(ALICE_UID).update({
      role: "ADMIN",
      updatedAt: new Date(),
    })
  );
});

test("Legacy ADMIN document missing uid and createdAt can update allowed fields without failing rules", async () => {
  const legacyNoUid = "legacy_no_uid_admin";
  await testEnv.withSecurityRulesDisabled(async (context) => {
    await context.firestore().collection("users").doc(legacyNoUid).set({
      email: "lwin09528@gmail.com",
      role: "ADMIN",
      preferredLanguage: "",
    });
  });

  const db = testEnv.authenticatedContext(legacyNoUid, { email: "lwin09528@gmail.com" }).firestore();
  await assertSucceeds(
    db.collection("users").doc(legacyNoUid).update({
      provider: "password",
      preferredLanguage: "my",
      updatedAt: new Date(),
    })
  );

  // Attempting to forge uid to someone else's UID still fails
  await assertFails(
    db.collection("users").doc(legacyNoUid).update({
      uid: ALICE_UID,
      updatedAt: new Date(),
    })
  );
});

test("Legacy ADMIN document with empty string uid can update allowed fields without failing rules", async () => {
  const legacyEmptyUid = "legacy_empty_uid_admin";
  await testEnv.withSecurityRulesDisabled(async (context) => {
    await context.firestore().collection("users").doc(legacyEmptyUid).set({
      uid: "",
      email: "lwin09528@gmail.com",
      role: "ADMIN",
      preferredLanguage: "en",
      createdAt: new Date(),
    });
  });

  const db = testEnv.authenticatedContext(legacyEmptyUid, { email: "lwin09528@gmail.com" }).firestore();
  await assertSucceeds(
    db.collection("users").doc(legacyEmptyUid).update({
      provider: "password",
      preferredLanguage: "my",
      updatedAt: new Date(),
    })
  );

  // Escalating USER to ADMIN or forging another user's UID still fails
  await assertFails(
    db.collection("users").doc(legacyEmptyUid).update({
      uid: BOB_UID,
      updatedAt: new Date(),
    })
  );
});

test("Users cannot modify their own coinBalance or accountStatus", async () => {
  await testEnv.withSecurityRulesDisabled(async (context) => {
    await context.firestore().collection("users").doc(ALICE_UID).set({
      uid: ALICE_UID,
      email: "alice@example.com",
      role: "USER",
      coinBalance: 10,
      accountStatus: "ACTIVE",
      createdAt: new Date(),
    });
  });

  const aliceDb = testEnv.authenticatedContext(ALICE_UID).firestore();
  await assertFails(
    aliceDb.collection("users").doc(ALICE_UID).update({
      coinBalance: 9999,
      updatedAt: new Date(),
    })
  );
  await assertFails(
    aliceDb.collection("users").doc(ALICE_UID).update({
      accountStatus: "RESTRICTED",
      updatedAt: new Date(),
    })
  );
  await assertSucceeds(
    aliceDb.collection("users").doc(ALICE_UID).update({
      preferredLanguage: "en",
      updatedAt: new Date(),
    })
  );
});

test("Users can submit PENDING KBZPay/WavePay orders, but cannot forge APPROVED orders or approve their own", async () => {
  const aliceDb = testEnv.authenticatedContext(ALICE_UID).firestore();
  await assertSucceeds(
    aliceDb.collection("orders").doc("order_pending_1").set({
      userId: ALICE_UID,
      userEmail: "alice@example.com",
      packageId: "pack_100",
      packageName: "100 Coins",
      coinsGranted: 100,
      amountMmk: 3000,
      paymentMethod: "KBZPAY",
      referenceId: "KBZ-123456",
      status: "PENDING",
      createdAt: new Date(),
    })
  );

  // Forging APPROVED order directly fails
  await assertFails(
    aliceDb.collection("orders").doc("order_forged").set({
      userId: ALICE_UID,
      packageId: "pack_100",
      packageName: "100 Coins",
      coinsGranted: 100,
      amountMmk: 3000,
      paymentMethod: "WAVEPAY",
      referenceId: "WAVE-999",
      status: "APPROVED",
      createdAt: new Date(),
    })
  );

  // Updating own order to APPROVED fails even if somehow attempted
  await assertFails(
    aliceDb.collection("orders").doc("order_pending_1").update({
      status: "APPROVED",
    })
  );

  // Reading another user's order or transaction fails
  const bobDb = testEnv.authenticatedContext(BOB_UID).firestore();
  await assertFails(bobDb.collection("orders").doc("order_pending_1").get());
  await assertFails(
    aliceDb.collection("transactions").doc("fake_tx").set({
      userId: ALICE_UID,
      amountCoins: 1000,
    })
  );
});

test("Premium chapterBodies cannot be read unless user unlocked the chapter or is an admin", async () => {
  await testEnv.withSecurityRulesDisabled(async (context) => {
    const db = context.firestore();
    await db.collection("content").doc("prem_book").set({
      title: "Premium Book",
      author: "Author",
      contentType: "NOVEL",
      published: true,
      visibility: true,
      isPremium: true,
      createdAt: new Date(),
    });
    await db.collection("content").doc("prem_book").collection("chapters").doc("ch1").set({
      contentId: "prem_book",
      chapterNumber: 1,
      title: "VIP Chapter",
      contentType: "TEXT",
      textContent: "",
      isPremium: true,
      coinCost: 25,
      published: true,
      createdAt: new Date(),
    });
    await db.collection("content").doc("prem_book").collection("chapterBodies").doc("ch1").set({
      contentId: "prem_book",
      chapterId: "ch1",
      textContent: "Paid VIP Content",
    });
    await db
      .collection("users")
      .doc(BOB_UID)
      .collection("unlockedChapters")
      .doc("prem_book_ch1")
      .set({
        contentId: "prem_book",
        chapterId: "ch1",
        coinCost: 25,
        unlockedAt: new Date(),
      });
  });

  await seedAdminUsernameDoc();
  const aliceDb = testEnv.authenticatedContext(ALICE_UID).firestore();
  const bobDb = testEnv.authenticatedContext(BOB_UID).firestore();
  const adminDb = testEnv.authenticatedContext(ADMIN_UID, ADMIN_CLAIMS).firestore();

  // Alice has NOT unlocked ch1 -> blocked from chapterBodies
  await assertFails(
    aliceDb.collection("content").doc("prem_book").collection("chapterBodies").doc("ch1").get()
  );
  // Alice also cannot forge an unlock receipt
  await assertFails(
    aliceDb.collection("users").doc(ALICE_UID).collection("unlockedChapters").doc("prem_book_ch1").set({
      contentId: "prem_book",
      chapterId: "ch1",
    })
  );
  // Bob HAS unlocked ch1 -> allowed
  await assertSucceeds(
    bobDb.collection("content").doc("prem_book").collection("chapterBodies").doc("ch1").get()
  );
  // Admin -> allowed
  await assertSucceeds(
    adminDb.collection("content").doc("prem_book").collection("chapterBodies").doc("ch1").get()
  );
});

test("Single administrator enforcement blocks spoofed UID, wrong email, or missing /usernames/aizel", async () => {
  await seedAdminUsernameDoc();

  // 1. Different UID even with email + admin + role claims -> DENIED
  const wrongUidDb = testEnv.authenticatedContext("attacker_uid", ADMIN_CLAIMS).firestore();
  await assertFails(wrongUidDb.collection("appSettings").doc("config").set({ defaultChapterCoinCost: 50 }));

  // 2. Authorized UID but wrong email -> DENIED
  const wrongEmailDb = testEnv.authenticatedContext(ADMIN_UID, {
    email: "spoof@example.com",
    admin: true,
    role: "admin",
  }).firestore();
  await assertFails(wrongEmailDb.collection("appSettings").doc("config").set({ defaultChapterCoinCost: 50 }));

  // 3. Revoked or mismatched claims -> DENIED
  const mismatchedDb = testEnv.authenticatedContext(ADMIN_UID, {
    email: ADMIN_EMAIL,
    admin: true,
    role: "user",
  }).firestore();
  await assertFails(mismatchedDb.collection("coinPackages").doc("pkg1").set({ name: "Free", coins: 100, priceMmk: 1, active: true }));

  // 4. Without /usernames/aizel pointing to ADMIN_UID -> DENIED
  await testEnv.withSecurityRulesDisabled(async (context) => {
    await context.firestore().collection("usernames").doc("aizel").delete();
  });
  const missingUsernameAdminDb = testEnv.authenticatedContext(ADMIN_UID, ADMIN_CLAIMS).firestore();
  await assertFails(missingUsernameAdminDb.collection("appSettings").doc("config").set({ defaultChapterCoinCost: 50 }));
});

test("Username directory is server-managed, non-enumerable, and profile username fields are immutable from client", async () => {
  await testEnv.withSecurityRulesDisabled(async (context) => {
    const db = context.firestore();
    await db.collection("usernames").doc("alice_reader").set({
      username: "Alice_Reader",
      usernameLower: "alice_reader",
      uid: ALICE_UID,
      createdAt: new Date(),
    });
    await db.collection("usernames").doc("bob_reader").set({
      username: "Bob_Reader",
      usernameLower: "bob_reader",
      uid: BOB_UID,
      createdAt: new Date(),
    });
    await db.collection("users").doc(ALICE_UID).set({
      uid: ALICE_UID,
      username: "Alice_Reader",
      usernameLower: "alice_reader",
      email: "alice@example.com",
      provider: "password",
      role: "USER",
      preferredLanguage: "en",
      coinBalance: 0,
      accountStatus: "ACTIVE",
      createdAt: new Date(),
      updatedAt: new Date(),
    });
  });

  const aliceDb = testEnv.authenticatedContext(ALICE_UID, { email: "alice@example.com" }).firestore();
  const unauthDb = testEnv.unauthenticatedContext().firestore();

  // Unauthenticated cannot read or list /usernames
  await assertFails(unauthDb.collection("usernames").doc("alice_reader").get());
  await assertFails(unauthDb.collection("usernames").get());

  // Alice can read her own /usernames entry, cannot read Bob's, cannot list /usernames, cannot write /usernames
  await assertSucceeds(aliceDb.collection("usernames").doc("alice_reader").get());
  await assertFails(aliceDb.collection("usernames").doc("bob_reader").get());
  await assertFails(aliceDb.collection("usernames").get());
  await assertFails(
    aliceDb.collection("usernames").doc("new_handle").set({
      username: "new_handle",
      usernameLower: "new_handle",
      uid: ALICE_UID,
    })
  );

  // Alice cannot mutate her username or usernameLower directly on /users/{uid}
  await assertFails(
    aliceDb.collection("users").doc(ALICE_UID).update({
      username: "Hacked_Handle",
      updatedAt: new Date(),
    })
  );
  await assertFails(
    aliceDb.collection("users").doc(ALICE_UID).update({
      usernameLower: "hacked_handle",
      updatedAt: new Date(),
    })
  );
});

