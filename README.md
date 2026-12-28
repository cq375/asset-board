# 资产看板

把交易所和链上的钱汇总到一个网页里。纯静态网页，没有数据库，打开就能用。需要给交易所密钥绑定固定 IP 的话，可以选装一个很小的转发服务。

**在线使用：https://cq375.github.io/asset-board/** （可以先点“先看看演示效果”）

## 有什么

- **一眼看清钱在哪、是什么币**：每个账户一根条，长短是钱多钱少，颜色是装的什么币。点一下账户能看明细，也可以自己分组。
- **总资产和走势**：人民币、美元随时切换。记满一天后开始画走势线。
- **资产体检**：波动大的币占多少、钱是不是太集中、冷钱包够不够。
- **合约持仓**：把各家的多单空单放在一起，看抵消之后还剩多少敞口。
- **全程加密**：密钥、地址、记录都用你的密码加密，只存在你自己的浏览器里。

## 能读到什么

| 来源 | 能读到 | 读不到，需要手动补 |
|---|---|---|
| 币安 | 现货、活期理财、U 本位和币本位合约、统一账户；**转发服务**：资金账户、定期理财、杠杆、机器人、跟单 | 没有转发服务时：资金账户、定期理财、杠杆账户 |
| 欧易 | 交易账户、资金账户、理财 | 交易机器人、跟单 |
| Bybit | 统一账户、资金账户、理财、机器人、跟单、借贷 | 反向合约的持仓明细（余额照常计入） |
| Bitget | 现货、合约、统一账户；**转发服务**：资金账户、理财、机器人、合约持仓明细 | 没有转发服务时：理财、机器人、合约持仓明细；跟单 |
| Gate | **只有转发服务能读**：现货、合约、统一账户、余币宝和其他账户 | |
| Aster | 现货、合约 | |
| Hyperliquid | 现货、合约、第三方盘、金库、质押 | |
| Lighter | 现货、合约、金库、质押 | 正在解锁的资产 |
| EVM | 8 条链的主流币，以太坊、Base、Arbitrum、Polygon 上有市价的其他代币；填 Key 后可读全部代币和 DeFi（见下） | 没填 Key 时的 DeFi 仓位 |
| Solana | 有市价的代币；填 Zerion Key 后代币更全（见下） | 质押和 DeFi，Zerion 目前也不支持 |
| Bitcoin、Tron、Sui、TON、狗狗币 | 余额；Tron、Sui、TON 含质押和有市价的代币 | |

想读到 EVM 链上的质押、借贷、流动性这些 DeFi 仓位，有两个办法：

- **Zerion，免费**：Zerion 规定只有本机打开的网页能用，所以要用“本机”方式打开看板，或者装转发服务，网页版不行。
- **DeBank，付费**：网页版和本机都能用，只覆盖 EVM 链，需要先在 DeBank Cloud 买额度。

Backpack、Extended 不允许网页直接读取，纯前端做不到，请用“手动资产”补上。

交易所部分按官方文档编写，但各家账户类型很多，没法全部验证。第一次添加后，请和交易所 App 里的数字核对一遍。用转发服务时，币安、Bitget、Gate 还会自动和官方总额对一遍，差得多就提醒（币安和 Bitget 的统一账户除外）。

## 多久更新一次

每个账户每天自动更新一次，一个一个排队读，免得被对方限制次数。没读到的会隔一阵自动再试。想马上看最新的，点“刷新”。

看板是网页，只有打开并解锁时才会更新。

## 怎么打开

- **网页版**：打开上面的网址。也可以把仓库 Fork 到自己名下，在 Settings → Pages 里选择 `main` 分支根目录，用自己的网址。
- **本机**：苹果电脑下载后双击 `启动看板.command`。
- **自己的服务器**：见下面的“转发服务”。

这几种方式的数据互不相通，换一台设备或换一个浏览器也一样。要搬过去，就在“设置 → 备份与安全”里导出备份，再到另一边恢复。

## 转发服务（可选）

交易所密钥最好绑定固定 IP，但家里和手机的 IP 会变。把看板放到自己的服务器上，再开启 `server/relay.py`，交易所的查询就会从服务器发出，密钥只要绑定服务器的 IP。

- 只转发 `relay.py` 里列出的查询接口，没有下单、划转、提币。
- Secret 仍然只在浏览器里算签名，不经过服务器。API Key、签名和 Passphrase 会经过，但不保存、不写日志。
- 要有访问口令才能用。服务器上只存口令的哈希值。
- 只用 Python 自带功能，不用装依赖。需要一个域名，因为网页加密功能只在 HTTPS 下可用。

以 Ubuntu 和 Caddy 为例，把 `board.example.com` 换成你的域名：

```
# 1. 网页文件和转发程序
sudo mkdir -p /var/www/asset-board /opt/asset-board
sudo cp -r index.html manifest.webmanifest icon.svg icon-180.png css js font /var/www/asset-board/
sudo cp server/relay.py /opt/asset-board/

# 2. 生成访问口令。屏幕上显示的这一行要自己存好，服务器上只留哈希值
KEY=$(openssl rand -hex 16); echo "访问口令：$KEY"
printf 'BOARD_ORIGIN=https://board.example.com\nBOARD_KEY_SHA256=%s\n' "$(printf %s "$KEY" | sha256sum | cut -d' ' -f1)" | sudo install -m 600 /dev/stdin /etc/asset-board.env

# 3. 启动转发服务
sudo cp server/asset-board.service /etc/systemd/system/
sudo systemctl enable --now asset-board

# 4. 启用网站，证书会自动申请（先放行 80 和 443 端口，并改好 Caddyfile 里的域名）
sudo apt install caddy
sudo cp server/Caddyfile /etc/caddy/Caddyfile
sudo systemctl reload caddy
```

打开网页后，到“设置 → 交易所”填访问口令，页面会显示白名单要填的 IP。

## 数据存在哪

密钥、钱包地址、资产记录都用你的密码加密（PBKDF2 60 万次 + AES-256-GCM），只存在当前浏览器里，不会进入代码仓库。

- 密码忘了无法找回。
- 清理浏览器数据、换设备之前，先导出备份。
- 苹果手机请把网页“添加到主屏幕”再用，否则一段时间不打开，Safari 可能会清掉数据。

## 安全设计

- **只用只读密钥，永远不要填私钥或助记词。** 填了类似私钥的内容会被拦下并清空。
- 只调用查询接口，代码里没有下单、划转、提币功能。
- Secret 只在浏览器里计算签名，不会发出去。
- `index.html` 顶部有一份连接白名单，网页只能连接名单里的地址，也不能加载外部代码。
- 欧易、Bybit 的密钥如果带交易或提币权限，会直接拒绝；经转发服务时，币安也会自动检查。其他几家查不到或查不全，要自己确认只勾了读取。
- 查询余额时，公开的钱包地址会发给对应的公共服务（公链节点、Blockscout、DefiLlama、Jupiter、Hyperliquid、Lighter 等），它们能看到你查了哪些地址。

## 不要公开的东西

这个仓库是公开的。自己改代码、提交或者提 Issue 之前，请先检查，不要带上这些内容：

- API Key、Secret、Passphrase、Zerion 或 DeBank 的 Key、访问口令、备份文件。
- 自己的钱包地址、服务器 IP、域名。
- 能看到金额、账户名或地址的截图。要截图的话，先点“隐藏金额”，再把账户名和地址打码；也可以用演示数据截图。

仓库里的演示数据是编的，测试用的地址和密钥是公开示例。

## 致谢与来源

这个项目参考了两位独立开发者的开源作品，谢谢他们。两个项目都是 MIT 许可证，版权声明原文见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。

界面里的数字和英文字体是 [Space Grotesk](https://github.com/floriankarsten/space-grotesk)，SIL OFL 1.1 许可证。

### [0xRabit/dsh-crypto-portfolio](https://github.com/0xRabit/dsh-crypto-portfolio)，作者 [0xRabit](https://github.com/0xRabit)

| 用了什么 | 怎么用的 | 在哪个文件 |
|---|---|---|
| 资产体检的三项指标和分级线 | **移植**：把 `tracker/health.py` 用 JavaScript 重写，改成按每一笔资产计算 | `js/health.js` |
| 多个数据源依次尝试，失败自动换下一个 | 参考思路，代码自己写 | `js/indexers.js`、`js/prices.js`、`js/chains.js` |
| 把 Bybit 的定期和结构化理财、币安的资金账户和杠杆账户也算进来 | 参考思路，代码按官方文档自己写 | `js/exchanges.js` |

### [your-quantguy/crypto-portfolio-tracker-oss](https://github.com/your-quantguy/crypto-portfolio-tracker-oss)，作者 [@yourQuantGuy](https://x.com/yourQuantGuy)

| 用了什么 | 怎么用的 | 在哪个文件 |
|---|---|---|
| 给账户分组统计 | 参考思路，代码自己写 | `js/portfolio.js`、`js/app.js` |
| 合约持仓单独展示，不重复计入总资产 | 参考思路，代码自己写 | `js/perpdex.js`、`js/exchanges.js` |
| 用 DeBank 读 DeFi 仓位，Hyperliquid 改为直接读取 | 参考思路，代码按官方文档自己写 | `js/indexers.js` |
| 在服务器端读取 Gate 和 Bitget 时该查哪些账户 | 参考思路，代码自己写 | `js/exchanges.js` |

其余部分是本项目自己写的，包括加密存储、界面、走势图、网页直连交易所，以及其他链和平台的读取。

本项目与上面两位作者、以及文中提到的交易所和服务商都没有隶属关系，也不代表他们认可本项目。

## 许可证

[MIT](LICENSE)。显示的数字仅供参考，不构成投资建议。

## 改代码后自检

```
npm test
```
