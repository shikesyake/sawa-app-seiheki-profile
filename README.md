# 性癖プロファイル

本棚・pixiv・Chromeブックマークを2D/3Dと各軸で分類する、個人用の好みプロファイルアプリ。

- 構成: TypeScript (`client/` + `server/` + `drizzle/`)、SQLite `app.db`、アイコン `icon.webp`
- 2次元と3次元は完全分離。本棚データは既定で非表示
- 重複が多いものほど訴求が強い、という読みでスコアリング
- 元データは `sawa-clone` 内 `workspace/adult/`（分離保管、private必須）

## 履歴

旧バージョンスナップショットを1コミットずつ履歴化してある。コミット者は Sawa、コミット日時はスナップショット日時。現行版が最終コミット。

## 関連

- 本体クローン: https://github.com/shikesyake/sawa-clone （private）
- 復元手順は clone 側 `RESTORE.md` を参照
