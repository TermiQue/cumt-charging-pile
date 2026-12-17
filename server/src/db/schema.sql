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
  broken_ports VARCHAR(64) NOT NULL DEFAULT '',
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
  default_sort ENUM('distance', 'alphabetical', 'frequency') NOT NULL DEFAULT 'distance',
  default_campus ENUM('distance', 'nh', 'wc') NOT NULL DEFAULT 'distance',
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
  KEY idx_email_id (email, id),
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
  KEY idx_pile_suid (pile_suid),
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
  KEY idx_user_updated (user_id, updated_at),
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

-- ============================================================================
-- 非注册访客服务端个性化与行为配置库（以浏览器会话标识 anon_id 持久留存，登录后自动合并至云端账户）
-- ============================================================================

CREATE TABLE IF NOT EXISTS guest_profiles (
  anon_id VARCHAR(40) NOT NULL,
  default_page ENUM('home', 'map') DEFAULT NULL,
  default_sort ENUM('distance', 'alphabetical', 'frequency') DEFAULT NULL,
  default_campus ENUM('distance', 'nh', 'wc') DEFAULT NULL,
  merged_user_id BIGINT UNSIGNED DEFAULT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  last_active_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (anon_id),
  KEY idx_guest_last_active (last_active_at),
  KEY idx_guest_merged_user (merged_user_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS guest_pinned_piles (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  anon_id VARCHAR(40) NOT NULL,
  pile_suid VARCHAR(32) NOT NULL,
  pin_order INT NOT NULL DEFAULT 0,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uk_guest_pile (anon_id, pile_suid),
  KEY idx_guest_order_suid (anon_id, pin_order, pile_suid),
  KEY idx_guest_pile_suid (pile_suid)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS guest_search_history (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  anon_id VARCHAR(40) NOT NULL,
  campus_code ENUM('nh', 'wc') NOT NULL,
  keyword VARCHAR(64) NOT NULL,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uk_guest_campus_kw (anon_id, campus_code, keyword),
  KEY idx_guest_campus_time_kw (anon_id, campus_code, updated_at, keyword),
  KEY idx_guest_updated (anon_id, updated_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS guest_pile_stats (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  anon_id VARCHAR(40) NOT NULL,
  pile_suid VARCHAR(32) NOT NULL,
  hit_count INT UNSIGNED NOT NULL DEFAULT 0,
  decay_score DOUBLE NOT NULL DEFAULT 0,
  last_interacted_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uk_guest_pile_stat (anon_id, pile_suid),
  KEY idx_guest_stats_cover (anon_id, pile_suid, decay_score, last_interacted_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ============================================================================
-- 推荐排序模型训练特征库（替代冷启动/无定位下的按字母序排序）
-- ============================================================================

-- 1. 访问会话与时空终端上下文特征表（桥接匿名设备 anon_id 与登录账号 user_id）
CREATE TABLE IF NOT EXISTS ml_visit_sessions (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  session_key VARCHAR(40) NOT NULL,
  anon_id VARCHAR(40) NOT NULL DEFAULT '',
  user_id BIGINT UNSIGNED DEFAULT NULL,
  ip_hash CHAR(16) NOT NULL DEFAULT '',
  ip_subnet_hash CHAR(16) NOT NULL DEFAULT '',
  campus_code ENUM('nh', 'wc') NOT NULL DEFAULT 'nh',
  entry_page ENUM('home', 'map') NOT NULL DEFAULT 'home',
  initial_sort_mode VARCHAR(20) NOT NULL DEFAULT 'alphabetical',
  has_geo TINYINT(1) NOT NULL DEFAULT 0,
  user_lat DECIMAL(10, 6) DEFAULT NULL,
  user_lng DECIMAL(10, 6) DEFAULT NULL,
  geo_accuracy_m INT UNSIGNED DEFAULT NULL,
  device_type VARCHAR(16) NOT NULL DEFAULT 'mobile',
  container_env VARCHAR(16) NOT NULL DEFAULT 'browser',
  os_family VARCHAR(20) NOT NULL DEFAULT '',
  viewport_w SMALLINT UNSIGNED DEFAULT NULL,
  viewport_h SMALLINT UNSIGNED DEFAULT NULL,
  day_of_week TINYINT UNSIGNED NOT NULL,
  hour_of_day TINYINT UNSIGNED NOT NULL,
  request_count INT UNSIGNED NOT NULL DEFAULT 0,
  event_count INT UNSIGNED NOT NULL DEFAULT 0,
  started_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  last_active_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uk_ml_session_key (session_key),
  KEY idx_ml_sess_anon_time (anon_id, started_at),
  KEY idx_ml_sess_user_time (user_id, started_at),
  KEY idx_ml_sess_campus_time (campus_code, started_at),
  KEY idx_ml_sess_started (started_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 2. 全量 API 请求详细数据流水表（保留每一次请求的上下文、曝光桩列表、耗时与清洗后参数）
CREATE TABLE IF NOT EXISTS ml_request_traces (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  req_id VARCHAR(40) NOT NULL,
  session_key VARCHAR(40) NOT NULL DEFAULT '',
  anon_id VARCHAR(40) NOT NULL DEFAULT '',
  user_id BIGINT UNSIGNED DEFAULT NULL,
  ip_hash CHAR(16) NOT NULL DEFAULT '',
  ip_subnet_hash CHAR(16) NOT NULL DEFAULT '',
  http_method VARCHAR(10) NOT NULL,
  endpoint VARCHAR(96) NOT NULL,
  status_code SMALLINT UNSIGNED NOT NULL,
  duration_ms INT UNSIGNED NOT NULL,
  campus_code VARCHAR(8) NOT NULL DEFAULT '',
  page_mode VARCHAR(16) NOT NULL DEFAULT '',
  sort_mode VARCHAR(20) NOT NULL DEFAULT '',
  trigger_type VARCHAR(24) NOT NULL DEFAULT '',
  has_geo TINYINT(1) NOT NULL DEFAULT 0,
  user_lat DECIMAL(10, 6) DEFAULT NULL,
  user_lng DECIMAL(10, 6) DEFAULT NULL,
  geo_accuracy_m INT UNSIGNED DEFAULT NULL,
  target_suid_count SMALLINT UNSIGNED NOT NULL DEFAULT 0,
  target_suids_csv VARCHAR(512) NOT NULL DEFAULT '',
  request_params_json JSON DEFAULT NULL,
  client_env VARCHAR(16) NOT NULL DEFAULT '',
  device_type VARCHAR(16) NOT NULL DEFAULT '',
  os_family VARCHAR(20) NOT NULL DEFAULT '',
  user_agent VARCHAR(255) NOT NULL DEFAULT '',
  day_of_week TINYINT UNSIGNED NOT NULL,
  hour_of_day TINYINT UNSIGNED NOT NULL,
  created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  KEY idx_ml_req_created (created_at),
  KEY idx_ml_req_anon_time (anon_id, created_at),
  KEY idx_ml_req_user_time (user_id, created_at),
  KEY idx_ml_req_endpoint_time (endpoint, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 3. 细粒度用户交互行为与隐式/显式反馈标签表（含列表曝光位置 list_rank、停留时长 dwell_ms、实时空闲口特征与同屏负样本候选）
CREATE TABLE IF NOT EXISTS ml_behavior_events (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  session_key VARCHAR(40) NOT NULL DEFAULT '',
  anon_id VARCHAR(40) NOT NULL DEFAULT '',
  user_id BIGINT UNSIGNED DEFAULT NULL,
  ip_subnet_hash CHAR(16) NOT NULL DEFAULT '',
  event_type VARCHAR(32) NOT NULL,
  reward_weight FLOAT NOT NULL DEFAULT 0,
  campus_code ENUM('nh', 'wc') NOT NULL DEFAULT 'nh',
  page_mode VARCHAR(16) NOT NULL DEFAULT 'home',
  sort_mode VARCHAR(20) NOT NULL DEFAULT '',
  target_suid VARCHAR(32) DEFAULT NULL,
  group_key VARCHAR(64) NOT NULL DEFAULT '',
  list_rank SMALLINT UNSIGNED DEFAULT NULL,
  distance_m INT UNSIGNED DEFAULT NULL,
  pile_online TINYINT(1) DEFAULT NULL,
  avail_ports TINYINT UNSIGNED DEFAULT NULL,
  almost_full_ports TINYINT UNSIGNED DEFAULT NULL,
  busy_ports TINYINT UNSIGNED DEFAULT NULL,
  port_number TINYINT UNSIGNED DEFAULT NULL,
  channel VARCHAR(24) NOT NULL DEFAULT '',
  search_keyword VARCHAR(64) NOT NULL DEFAULT '',
  dwell_ms INT UNSIGNED DEFAULT NULL,
  candidates_json JSON DEFAULT NULL,
  day_of_week TINYINT UNSIGNED NOT NULL,
  hour_of_day TINYINT UNSIGNED NOT NULL,
  minute_of_day SMALLINT UNSIGNED NOT NULL,
  created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  KEY idx_ml_evt_created (created_at),
  KEY idx_ml_evt_type_time (event_type, created_at),
  KEY idx_ml_evt_type_suid (event_type, target_suid),
  KEY idx_ml_evt_anon_time (anon_id, created_at),
  KEY idx_ml_evt_user_time (user_id, created_at),
  KEY idx_ml_evt_suid_time (target_suid, created_at),
  KEY idx_ml_evt_campus_slot (campus_code, day_of_week, hour_of_day)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 4. 充电桩时空供需与占用态势采样表（构建各时段各桩空闲先验概率 P(avail|suid,dow,time)）
CREATE TABLE IF NOT EXISTS ml_pile_supply_snapshots (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  pile_suid VARCHAR(32) NOT NULL,
  campus_code ENUM('nh', 'wc') NOT NULL,
  group_key VARCHAR(64) NOT NULL DEFAULT '',
  online TINYINT(1) NOT NULL DEFAULT 0,
  port_count TINYINT UNSIGNED NOT NULL DEFAULT 12,
  avail_ports TINYINT UNSIGNED NOT NULL DEFAULT 0,
  almost_full_ports TINYINT UNSIGNED NOT NULL DEFAULT 0,
  busy_ports TINYINT UNSIGNED NOT NULL DEFAULT 0,
  total_power_w INT UNSIGNED NOT NULL DEFAULT 0,
  day_of_week TINYINT UNSIGNED NOT NULL,
  hour_of_day TINYINT UNSIGNED NOT NULL,
  minute_of_day SMALLINT UNSIGNED NOT NULL,
  sampled_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  KEY idx_ml_sup_suid_time (pile_suid, sampled_at),
  KEY idx_ml_sup_campus_slot (campus_code, day_of_week, hour_of_day),
  KEY idx_ml_sup_sampled (sampled_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
