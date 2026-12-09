CREATE TABLE IF NOT EXISTS charging_piles (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  suid VARCHAR(32) NOT NULL,
  device_id INT UNSIGNED NOT NULL,
  uid VARCHAR(32) DEFAULT NULL,
  campus_code ENUM('nh', 'wc') NOT NULL,
  campus_name VARCHAR(32) NOT NULL,
  region_name VARCHAR(32) NOT NULL,
  group_key VARCHAR(64) NOT NULL DEFAULT '',
  display_name VARCHAR(64) NOT NULL,
  backend_name VARCHAR(64) NOT NULL,
  pinyin_sort_key VARCHAR(128) NOT NULL,
  node_index INT UNSIGNED NOT NULL DEFAULT 1,
  station_id INT UNSIGNED DEFAULT NULL,
  station_device_count INT UNSIGNED NOT NULL DEFAULT 1,
  port_count INT UNSIGNED NOT NULL DEFAULT 12,
  longitude DECIMAL(10, 6) NOT NULL,
  latitude DECIMAL(10, 6) NOT NULL,
  map_x DECIMAL(8, 1) NOT NULL DEFAULT 0,
  map_y DECIMAL(8, 1) NOT NULL DEFAULT 0,
  model_code VARCHAR(32) NOT NULL DEFAULT 'BL12-KGN',
  org_name VARCHAR(64) NOT NULL DEFAULT '中国矿业大学',
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uk_suid (suid),
  KEY idx_campus_pinyin (campus_code, is_active, pinyin_sort_key),
  KEY idx_campus_group (campus_code, is_active, group_key)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS users (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  email VARCHAR(191) NOT NULL,
  password_hash VARCHAR(255) NOT NULL,
  status TINYINT(1) NOT NULL DEFAULT 1,
  default_page ENUM('home', 'map') NOT NULL DEFAULT 'home',
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uk_email (email)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS email_verification_codes (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  email VARCHAR(191) NOT NULL,
  purpose ENUM('register', 'reset') NOT NULL DEFAULT 'register',
  code VARCHAR(12) NOT NULL,
  ip_address VARCHAR(64) DEFAULT NULL,
  expires_at TIMESTAMP NOT NULL,
  used_at TIMESTAMP NULL DEFAULT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_email_created (email, created_at),
  KEY idx_email_purpose_unused (email, purpose, used_at, id),
  KEY idx_ip_created (ip_address, created_at),
  KEY idx_created_at (created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS user_pinned_piles (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  user_id BIGINT UNSIGNED NOT NULL,
  pile_suid VARCHAR(32) NOT NULL,
  pin_order INT NOT NULL DEFAULT 0,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uk_user_pile (user_id, pile_suid),
  KEY idx_user_order_suid (user_id, pin_order, pile_suid),
  CONSTRAINT fk_pin_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS user_search_history (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  user_id BIGINT UNSIGNED NOT NULL,
  campus_code ENUM('nh', 'wc') NOT NULL,
  keyword VARCHAR(64) NOT NULL,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uk_user_campus_kw (user_id, campus_code, keyword),
  KEY idx_user_campus_time_kw (user_id, campus_code, updated_at, keyword),
  CONSTRAINT fk_search_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS user_pile_stats (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  user_id BIGINT UNSIGNED NOT NULL,
  pile_suid VARCHAR(32) NOT NULL,
  hit_count INT UNSIGNED NOT NULL DEFAULT 0,
  decay_score DOUBLE NOT NULL DEFAULT 0,
  last_interacted_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uk_user_pile_stat (user_id, pile_suid),
  KEY idx_user_stats_cover (user_id, pile_suid, decay_score, last_interacted_at),
  CONSTRAINT fk_stat_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS site_statistics (
  metric_key VARCHAR(48) NOT NULL,
  metric_value BIGINT UNSIGNED NOT NULL DEFAULT 0,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (metric_key)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS site_daily_stats (
  stat_date DATE NOT NULL,
  visit_count BIGINT UNSIGNED NOT NULL DEFAULT 0,
  register_count BIGINT UNSIGNED NOT NULL DEFAULT 0,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (stat_date)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
