# 角色陪聊评测

在本目录使用 Python 3、Go 和包含基线提交的 Git 仓库。以下命令只在本地构建基线和工作区的采集程序，核对固定对话历史，不调用模型。

    python3 -B run.py
    python3 -B run.py --fixture holdout.json

可用 --base 指定本地基线。capture.go 调用真实 Turn，固定历史只还原双方台词。对比历史时仅忽略旧基线派生的 Agreements 索引，实际采样与回放保留双方完整请求。离线输入一致不代表回复质量相同。

run.py 的 --live 模式采样固定历史，chain.py 的 --live 模式让两个版本各自接续已接受的回复。在线采样需要 DEEPSEEK_API_KEY 和新的 --output 目录，会向模型发送场景与对话并可能产生费用。仅在获得授权后使用。回放自己的配对采样时，用 --verify 指向该次输出目录，并保持基线、用例、采样数和候选代码一致。
