'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');

const KEYA_DIR = path.join(os.homedir(), '.keya');
const CONFIG_PATH = path.join(KEYA_DIR, 'config.json');
const SESSIONS_DIR = path.join(KEYA_DIR, 'sessions');

const DEFAULTS = {
  baseURL: 'http://127.0.0.1:20128/v1',
  apiKey: '',
  model: 'cpa/kilo-auto/free',
};

function loadConfig() {
  let file = {};
  try { file = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8')); } catch {}
  const cfg = { ...DEFAULTS, ...file };
  if (process.env.KEYA_BASE_URL) cfg.baseURL = process.env.KEYA_BASE_URL;
  if (process.env.KEYA_API_KEY) cfg.apiKey = process.env.KEYA_API_KEY;
  if (process.env.KEYA_MODEL) cfg.model = process.env.KEYA_MODEL;
  cfg.baseURL = String(cfg.baseURL).replace(/\/+$/, '');
  return cfg;
}

function publicConfig(cfg) {
  return { baseURL: cfg.baseURL, model: cfg.model, apiKey: cfg.apiKey ? '*** (ter-set)' : '(kosong)' };
}

module.exports = { loadConfig, publicConfig, KEYA_DIR, CONFIG_PATH, SESSIONS_DIR, DEFAULTS };
