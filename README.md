# 音MAD HoF

https://hof.otodb.net/

何らかの形で殿堂入りした音MADのリスト．
画像などは[otoDB](https://otodb.net)のリソースになるべく寄せるようにしている．

## サムネイル

ビルドのたびに次の順で引く．リポジトリにキャッシュは持たない．

1. otoDB の DB を公開している [SQLBin](https://sqlbin.otodb.net/)．全投稿の題名とサムネイルを 1 回の問い合わせで取る．
2. そこに無いニコニコ動画は，[スナップショット検索API](https://site.nicovideo.jp/search-api-docs/snapshot) でまとめて引く．

どちらにも無いもの（削除された動画，otoDB に未登録の YouTube や X など）は代替画像になる．
どちらかの取得に失敗すると，ビルドは失敗する．
SQL は `thumbnails.ts` にある．

## License

[MIT](./LICENSE)
