# 音MAD HoF

https://hof.otodb.net/

何らかの形で殿堂入りした音MADのリスト．
画像などは[otoDB](https://otodb.net)のリソースになるべく寄せるようにしている．

## サムネイルのキャッシュ

タイトルとサムネイルの URL は [roxy](https://github.com/otoDB/roxy) から取得し，`public/roxy.json` にキャッシュする．
このファイルは git で管理せず，サイトと一緒にデプロイする．
ビルドは https://hof.otodb.net/roxy.json を引き継いで，そこに無い URL だけを問い合わせる．

- 引き継ぎ元は `ROXY_CACHE_URL` で変えられる（空文字にすると引き継がない）．404 以外で取得に失敗すると，ビルドは失敗する．
- roxy が「見つからない」と返した URL は `null` として記録し，次からは問い合わせない．問い合わせ直すには `ROXY_RETRY_MISSING=1`．
- ビルドする環境から `roxy.otodb.net` と `hof.otodb.net` に届く必要がある（Cloudflare のチャレンジがかかると失敗する）．

## License

[MIT](./LICENSE)
