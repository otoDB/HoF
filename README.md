# 音MAD HoF

https://hof.otodb.net/

何らかの形で殿堂入りした音MADのリスト．
画像などは[otoDB](https://otodb.net)のリソースになるべく寄せるようにしている．

## サムネイル

ビルドのたびに次の順で引く．リポジトリにキャッシュは持たない．

1. otoDB が日次で書き出す [`snapshot.json`](https://otodb.net/snapshot.json)（作品に紐付いた投稿の一覧）．
2. そこに無いニコニコ動画は，[スナップショット検索API](https://site.nicovideo.jp/search-api-docs/snapshot) でまとめて引く．

どちらにも無いもの（削除された動画，otoDB に未登録の YouTube や X など）は代替画像になる．
どちらかの取得に失敗すると，ビルドは失敗する．
手元で別の索引を使うには，`OTODB_SNAPSHOT_URL` に URL（`file://` も可）を指定する．

## License

[MIT](./LICENSE)
