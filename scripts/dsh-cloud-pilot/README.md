# DSH Web 单实例试用环境

该环境用于在现有 Linux amd64 主机上验证一个未分配的 DSH Web 实例。企业登录插件来自本地安装包。构建使用锁定的依赖和 Node 镜像，安装期间仅构建容器需要访问软件仓库。运行时关闭容器外网络，应用只监听容器内的回环地址。未配置域名、证书、入口或用户凭据。

## 构建

在 Linux amd64 上从当前目录执行 `./build.sh`。脚本默认读取本仓库 packages 中的登录插件，也可以传入同版本 TGZ 的路径。需要具有 Docker 和 Compose 权限的构建账号。脚本不启动容器。

## 运行和检查

在存放 compose.yaml 的目录执行以下命令。项目名固定为 dsh-cloud-pilot，供一个试用实例使用。

```sh
docker compose up -d --no-build
docker compose ps
docker compose exec -T pilot node /opt/pilot/probe.mjs
docker compose stats --no-stream
docker compose stop
```

停止后可用 `docker compose start` 再次启动。具名卷 dsh-cloud-pilot_home 保存 /home/node 下的工作区和 DSH 状态。保留此卷，不要以清卷方式升级。试用期间不存放真实员工数据。

## 开放前

保持测试实例锁定。企业认证接口和模型网关当前不可达，离线健康检查只验证登录页、身份配置和匿名请求限制。允许试用前需在外层网关验证企业及员工归属，设置独立的运行环境及存储、受控网络出口、HTTPS 和 WebSocket 接入，并完成登录、退出、跨账号访问及容量测试。不要将该实例直接发布到公网或提供给多人共用。
