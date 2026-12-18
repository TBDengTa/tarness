---
name: docker-troubleshooting
description: Docker 与 Linux 服务排障：按状态与日志定位容器反复重启、端口不通、DNS、磁盘满、OOM、权限与挂载等问题，给出只读排查命令、修复与回滚步骤。
category: 运维部署
tags: [Docker, Linux, 排障]
version: 1.0.0
---

# Docker / Linux 故障排查

先取证再动手：优先只读命令查清状态，改动前先备份并说明回滚方式。

1. **先问清现象**：哪个服务、从什么时候开始、报错原文、最近是否发版或改配置、影响范围；不要在没有日志的情况下猜。
2. **标准排查顺序**：
   - 容器状态：`docker ps -a`、`docker inspect <name>`（看 State、ExitCode、OOMKilled、RestartCount）；
   - 日志：`docker logs --tail 200 <name>`，注意先看第一条异常而非最后一条；
   - 资源：`docker stats --no-stream`、`df -h`、`free -m`、`dmesg | tail`；
   - 网络：容器内 `getent hosts <host>`、`curl -v`；宿主机 `ss -lntp` 确认端口监听；检查端口映射与防火墙；
   - 配置：`docker compose config` 核对环境变量与挂载路径；确认 `.env` 与 compose 文件版本匹配。
3. **常见故障定位**：
   - 反复重启：ExitCode 137 → OOM 或被杀；1 → 应用启动异常；`docker inspect` 的 `.State.Error` 与日志首行是关键；
   - 端口不通：容器内服务只监听 127.0.0.1、端口映射写错、安全组/防火墙拦截、代理配置干扰；
   - DNS 解析失败：自定义网络下容器名解析、宿主机 resolv.conf、内网 DNS 超时；
   - 磁盘满：`docker system df`、镜像/日志/卷占用，清理前先确认哪些数据不能删；
   - 挂载权限：宿主机目录属主 UID/GID 与容器内用户不一致导致 Permission denied；
   - 镜像拉取失败：网络、镜像源、登录态（`docker login`）、架构不匹配（arm64/amd64）。
4. **修复原则**：一次只改一个变量；改动前记录原配置；优先临时止血（回滚上一版本镜像 / 恢复配置）再定位根因；数据卷操作前备份。
5. **验证与输出**：修复后给出验证命令与预期输出；最终汇报分「现象 → 证据 → 根因 → 修复步骤 → 验证结果 → 后续预防」。全程不要输出密钥、令牌与真实密码。