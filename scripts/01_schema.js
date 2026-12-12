// ЛР7. Крок 1-3: база blog_system, колекції з валідацією JSON Schema, унікальні індекси.
// Запуск: mongosh --quiet --file scripts/01_schema.js
// УВАГА: скрипт повністю видаляє та створює заново базу blog_system.
// (У --file-режимі команда `use` не працює, тому використовується getSiblingDB.)

db = db.getSiblingDB("blog_system");
db.dropDatabase();

const objectId = { bsonType: "objectId" };
const count = { bsonType: "number", minimum: 0 };

// ---------- users ----------
db.createCollection("users", {
  validator: {
    $jsonSchema: {
      bsonType: "object",
      required: ["username", "email", "password_hash", "role", "status", "created_at"],
      properties: {
        username: { bsonType: "string", minLength: 3, maxLength: 30,
          description: "Ім'я користувача: рядок від 3 до 30 символів" },
        email: { bsonType: "string",
          pattern: "^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\\.[a-zA-Z]{2,}$",
          description: "Email у стандартному форматі" },
        password_hash: { bsonType: "string", minLength: 60,
          description: "Хеш пароля (bcrypt, 60 символів)" },
        role: { enum: ["admin", "author", "reader"], description: "Роль: admin, author або reader" },
        status: { enum: ["active", "suspended", "deleted"] },
        profile: {
          bsonType: "object",
          properties: {
            full_name: { bsonType: "string" },
            bio: { bsonType: "string" },
            avatar_url: { bsonType: "string" },
            website: { bsonType: ["string", "null"] }
          }
        },
        statistics: {
          bsonType: "object",
          properties: { posts_count: count, comments_count: count }
        },
        created_at: { bsonType: "date" },
        last_login: { bsonType: "date" }
      }
    }
  },
  validationLevel: "strict",
  validationAction: "error"
});

// ---------- categories ----------
db.createCollection("categories", {
  validator: {
    $jsonSchema: {
      bsonType: "object",
      required: ["name", "slug", "created_at"],
      properties: {
        name: { bsonType: "string", minLength: 2, maxLength: 50 },
        slug: { bsonType: "string", pattern: "^[a-z0-9-]+$" },
        description: { bsonType: "string" },
        parent_id: { bsonType: ["objectId", "null"] },
        statistics: { bsonType: "object", properties: { posts_count: count } },
        created_at: { bsonType: "date" }
      }
    }
  },
  validationLevel: "strict",
  validationAction: "error"
});

// ---------- posts (коментарі вбудовані) ----------
db.createCollection("posts", {
  validator: {
    $jsonSchema: {
      bsonType: "object",
      required: ["title", "slug", "content", "author", "category", "status", "statistics", "created_at"],
      properties: {
        title: { bsonType: "string", minLength: 3, maxLength: 200 },
        slug: { bsonType: "string", pattern: "^[a-z0-9-]+$" },
        content: { bsonType: "string", minLength: 100,
          description: "Текст статті: мінімум 100 символів" },
        excerpt: { bsonType: "string", maxLength: 300 },
        author: {
          bsonType: "object",
          required: ["user_id", "username"],
          properties: { user_id: objectId, username: { bsonType: "string" }, avatar_url: { bsonType: "string" } }
        },
        category: {
          bsonType: "object",
          required: ["category_id", "name"],
          properties: { category_id: objectId, name: { bsonType: "string" } }
        },
        tags: { bsonType: "array", maxItems: 10, items: { bsonType: "string" } },
        search_terms: { bsonType: "array", items: { bsonType: "string" } },
        featured_image: { bsonType: "string" },
        status: { enum: ["draft", "published", "archived"] },
        version: { bsonType: "number", minimum: 1 },
        location: {
          bsonType: "object",
          required: ["type", "coordinates"],
          properties: {
            type: { enum: ["Point"] },
            coordinates: { bsonType: "array", minItems: 2, maxItems: 2, items: { bsonType: "number" } },
            city: { bsonType: "string" }
          }
        },
        votes: {
          bsonType: "array",
          items: {
            bsonType: "object",
            required: ["user_id", "value"],
            properties: { user_id: objectId, value: { enum: [1, -1] }, at: { bsonType: "date" } }
          }
        },
        comments: {
          bsonType: "array",
          items: {
            bsonType: "object",
            required: ["comment_id", "author", "text", "status", "created_at"],
            properties: {
              comment_id: objectId,
              parent_id: { bsonType: ["objectId", "null"], description: "Відповідь на інший коментар" },
              author: {
                bsonType: "object",
                required: ["user_id", "username"],
                properties: { user_id: objectId, username: { bsonType: "string" } }
              },
              text: { bsonType: "string", minLength: 1, maxLength: 2000 },
              status: { enum: ["pending", "approved", "rejected"] },
              likes: count,
              created_at: { bsonType: "date" }
            }
          }
        },
        statistics: {
          bsonType: "object",
          required: ["views", "likes", "dislikes", "comments_count"],
          properties: { views: count, likes: count, dislikes: count, comments_count: count }
        },
        created_at: { bsonType: "date" },
        updated_at: { bsonType: "date" },
        published_at: { bsonType: ["date", "null"] }
      }
    }
  },
  validationLevel: "strict",
  validationAction: "error"
});

// ---------- унікальні індекси ----------
db.users.createIndex({ username: 1 }, { unique: true });
db.users.createIndex({ email: 1 }, { unique: true });
db.categories.createIndex({ slug: 1 }, { unique: true });
db.categories.createIndex({ name: 1 }, { unique: true });
db.posts.createIndex({ slug: 1 }, { unique: true });

// ---------- перевірка валідації ----------
function tryInsert(label, coll, doc) {
  try {
    db.getCollection(coll).insertOne(doc);
    console.log(`${label} -> ВСТАВЛЕНО`);
  } catch (e) {
    console.log(`${label} -> ВІДХИЛЕНО (код ${e.code})`);
  }
}
const okHash = "$2b$10$" + "x".repeat(53);
tryInsert("1. роль 'guest'", "users", { username: "bad_role", email: "a@b.com", password_hash: okHash, role: "guest", status: "active", created_at: new Date() });
tryInsert("2. короткий username", "users", { username: "ab", email: "a@b.com", password_hash: okHash, role: "reader", status: "active", created_at: new Date() });
tryInsert("3. некоректний email", "users", { username: "bad_email", email: "not-an-email", password_hash: okHash, role: "reader", status: "active", created_at: new Date() });
tryInsert("4. короткий хеш пароля", "users", { username: "bad_hash", email: "c@d.com", password_hash: "123", role: "reader", status: "active", created_at: new Date() });
tryInsert("5. пост без автора", "posts", { title: "Без автора", slug: "no-author", content: "x".repeat(120), status: "draft", created_at: new Date() });
tryInsert("6. занадто короткий контент", "posts", {
  title: "Короткий пост", slug: "short-post", content: "Замало", status: "draft",
  author: { user_id: new ObjectId(), username: "tester" },
  category: { category_id: new ObjectId(), name: "Тест" },
  statistics: { views: 0, likes: 0, dislikes: 0, comments_count: 0 }, created_at: new Date()
});
tryInsert("7. slug з великими літерами", "categories", { name: "Тест", slug: "Bad Slug", created_at: new Date() });
console.log("Колекцій створено:", db.getCollectionNames().join(", "));
