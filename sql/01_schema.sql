-- Реляційна схема блог-системи (PostgreSQL 17) для порівняння з документною моделлю MongoDB.
-- Усі таблиці створюються заново.
DROP TABLE IF EXISTS notifications, post_versions, post_votes, comments, post_tags, tags, posts, categories, users CASCADE;

CREATE TABLE users (
    user_id       INT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    username      VARCHAR(30)  NOT NULL UNIQUE CHECK (char_length(username) >= 3),
    email         VARCHAR(100) NOT NULL UNIQUE CHECK (email ~ '^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$'),
    password_hash VARCHAR(255) NOT NULL CHECK (char_length(password_hash) >= 60),
    role          VARCHAR(10)  NOT NULL CHECK (role IN ('admin', 'author', 'reader')),
    status        VARCHAR(10)  NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended', 'deleted')),
    full_name     VARCHAR(100),
    bio           TEXT,
    created_at    TIMESTAMPTZ  NOT NULL DEFAULT now()
);

CREATE TABLE categories (
    category_id INT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    name        VARCHAR(50) NOT NULL UNIQUE,
    slug        VARCHAR(50) NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9-]+$'),
    description TEXT,
    parent_id   INT REFERENCES categories(category_id)
);

CREATE TABLE posts (
    post_id      INT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    title        VARCHAR(200) NOT NULL CHECK (char_length(title) >= 3),
    slug         VARCHAR(200) NOT NULL UNIQUE,
    content      TEXT NOT NULL CHECK (char_length(content) >= 100),
    excerpt      VARCHAR(300),
    author_id    INT NOT NULL REFERENCES users(user_id),
    category_id  INT NOT NULL REFERENCES categories(category_id),
    status       VARCHAR(10) NOT NULL CHECK (status IN ('draft', 'published', 'archived')),
    views        INT NOT NULL DEFAULT 0 CHECK (views >= 0),
    likes        INT NOT NULL DEFAULT 0 CHECK (likes >= 0),
    dislikes     INT NOT NULL DEFAULT 0 CHECK (dislikes >= 0),
    version      INT NOT NULL DEFAULT 1,
    latitude     DOUBLE PRECISION CHECK (latitude BETWEEN -90 AND 90),
    longitude    DOUBLE PRECISION CHECK (longitude BETWEEN -180 AND 180),
    city         VARCHAR(80),
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    published_at TIMESTAMPTZ,
    -- повнотекстовий пошук ('simple': без стемінгу, як default_language: "none" у MongoDB)
    search       TSVECTOR GENERATED ALWAYS AS (to_tsvector('simple', coalesce(title, '') || ' ' || coalesce(content, ''))) STORED
);

CREATE TABLE tags (
    tag_id INT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    name   VARCHAR(50) NOT NULL UNIQUE
);

CREATE TABLE post_tags (
    post_id INT NOT NULL REFERENCES posts(post_id) ON DELETE CASCADE,
    tag_id  INT NOT NULL REFERENCES tags(tag_id),
    PRIMARY KEY (post_id, tag_id)
);

-- вкладені коментарі: parent_id посилається на цю ж таблицю
CREATE TABLE comments (
    comment_id INT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    post_id    INT NOT NULL REFERENCES posts(post_id) ON DELETE CASCADE,
    user_id    INT NOT NULL REFERENCES users(user_id),
    parent_id  INT REFERENCES comments(comment_id) ON DELETE CASCADE,
    text       TEXT NOT NULL CHECK (char_length(text) BETWEEN 1 AND 2000),
    status     VARCHAR(10) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
    likes      INT NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE post_votes (
    post_id INT NOT NULL REFERENCES posts(post_id) ON DELETE CASCADE,
    user_id INT NOT NULL REFERENCES users(user_id),
    value   SMALLINT NOT NULL CHECK (value IN (1, -1)),
    PRIMARY KEY (post_id, user_id)
);

CREATE TABLE post_versions (
    post_id    INT NOT NULL REFERENCES posts(post_id) ON DELETE CASCADE,
    version    INT NOT NULL,
    title      VARCHAR(200) NOT NULL,
    content    TEXT NOT NULL,
    excerpt    VARCHAR(300),
    status     VARCHAR(10) NOT NULL,
    saved_by   INT NOT NULL REFERENCES users(user_id),
    saved_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    summary    VARCHAR(200),
    PRIMARY KEY (post_id, version)
);

CREATE TABLE notifications (
    notification_id INT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    user_id    INT NOT NULL REFERENCES users(user_id),
    type       VARCHAR(20) NOT NULL CHECK (type IN ('new_comment', 'comment_reply', 'comment_moderated')),
    post_id    INT REFERENCES posts(post_id) ON DELETE CASCADE,
    from_user  INT REFERENCES users(user_id),
    text       TEXT NOT NULL,
    is_read    BOOLEAN NOT NULL DEFAULT false,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
