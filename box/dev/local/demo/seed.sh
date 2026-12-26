#!/bin/bash
# Runs in the box: the pretend agent and two sample repositories. `seed.sh --remove` takes all of it out.
set -eu
A=$HOME/.config/swarmbox/addons/demo
if [ "${1:-}" = --remove ]; then
    rm -rf "$A" "$HOME/.local/bin/demo" "$HOME/.demo" "$HOME/demo"
    echo "demo removed (close its tabs in the Studio)"; exit 0
fi
here=$(cd "$(dirname "$0")" && pwd)
mkdir -p "$A" "$HOME/.local/bin"
cp -R "$here/addon/." "$A/"; chmod 755 "$A/install.sh"
install -m 755 "$here/demo.py" "$HOME/.local/bin/demo"
git config --global user.name >/dev/null || git config --global user.name "SwarmBox"
git config --global user.email >/dev/null || git config --global user.email "swarmbox@localhost"
for r in loja-api site-loja; do
    d=$HOME/demo/$r
    [ -d "$d/.git" ] && continue
    mkdir -p "$d/src"; cd "$d"; git init -q -b main
    printf '# %s\n\nRepositório de exemplo.\n\n## Mudanças\n' "$r" > README.md
    printf 'def total(itens):\n    return sum(i["preco"] for i in itens)\n' > src/carrinho.py
    git add -A; git commit -qm "Começo do projeto"
done
# A little past for the Studio's timeline: backdated commits on a branch of their own (demo/historico), made with plumbing, so main,
# the worktrees and the files are not touched. Once per repository. past <repo> <days ago> <message> ...
past() {
    cd "$HOME/demo/$1" || return 0; shift
    git show-ref -q --verify refs/heads/demo/historico && return 0
    parent=$(git rev-list --max-parents=0 main | tail -1); tree=$(git rev-parse "$parent^{tree}")
    while [ $# -gt 1 ]; do
        when=$(date -u -d "$1 days ago $(( $1 % 7 + 9 )):$(( $1 * 7 % 50 + 10 ))" +%Y-%m-%dT%H:%M:%SZ)
        parent=$(GIT_AUTHOR_DATE=$when GIT_COMMITTER_DATE=$when git commit-tree "$tree" -p "$parent" -m "$2"); shift 2
    done
    git update-ref refs/heads/demo/historico "$parent"
}
past loja-api 96 "Modelar o carrinho e os itens" 61 "Calcular o frete por região" 47 "Testes do cálculo de frete" 33 "Paginar a lista de pedidos" \
    19 "Corrigir arredondamento do total" 12 "Validar o CEP no checkout" 8 "Registrar pedidos cancelados" 5 "Enviar e-mail de confirmação" \
    2 "Ajustar o timeout do pagamento" 1 "Atualizar a documentação da API" 0 "Revisar as mensagens de erro do checkout"
past site-loja 75 "Página inicial com os destaques" 40 "Busca por nome de produto" 26 "Layout do carrinho no celular" 9 "Banner da promoção de fim de ano" \
    6 "Melhorar o contraste dos botões" 1 "Corrigir o link do rodapé"
swarmbox-addon link --user >/dev/null 2>&1 || true
swarmbox-agents generate >/dev/null 2>&1 || true
echo "demo ready: $HOME/demo"
