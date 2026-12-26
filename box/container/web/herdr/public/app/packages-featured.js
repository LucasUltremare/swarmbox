// Settings > Packages, "Popular": a hand-picked list of the command-line programs people most often add to a box, shown as a grid before
// any search. It is a curated list, not a measure of use (nothing in the box counts installs). Each one is a nixpkgs attribute checked
// against the package index, the program it runs when the name differs, and a category; what the image already ships is left out.
// The one-line descriptions are in the catalog (settings.pkg_desc_<attr with _ for - >).

export const PKG_CATEGORIES = ['cloud', 'k8s', 'db', 'lang', 'term', 'git', 'media', 'secrets'];

export const FEATURED_PACKAGES = [
  { attr: 'google-cloud-sdk', program: 'gcloud', cat: 'cloud' },
  { attr: 'awscli2', program: 'aws', cat: 'cloud' },
  { attr: 'azure-cli', program: 'az', cat: 'cloud' },
  { attr: 'flyctl', program: 'flyctl', cat: 'cloud' },
  { attr: 'opentofu', program: 'tofu', cat: 'cloud' },
  { attr: 'kubectl', program: 'kubectl', cat: 'k8s' },
  { attr: 'kubernetes-helm', program: 'helm', cat: 'k8s' },
  { attr: 'k9s', program: 'k9s', cat: 'k8s' },
  { attr: 'kind', program: 'kind', cat: 'k8s' },
  { attr: 'postgresql', program: 'psql', cat: 'db' },
  { attr: 'valkey', program: 'valkey-cli', cat: 'db' },
  { attr: 'mongosh', program: 'mongosh', cat: 'db' },
  { attr: 'nodejs_22', program: 'node', cat: 'lang' },
  { attr: 'go', program: 'go', cat: 'lang' },
  { attr: 'rustup', program: 'rustup', cat: 'lang' },
  { attr: 'deno', program: 'deno', cat: 'lang' },
  { attr: 'bun', program: 'bun', cat: 'lang' },
  { attr: 'uv', program: 'uv', cat: 'lang' },
  { attr: 'ripgrep', program: 'rg', cat: 'term' },
  { attr: 'fd', program: 'fd', cat: 'term' },
  { attr: 'fzf', program: 'fzf', cat: 'term' },
  { attr: 'bat', program: 'bat', cat: 'term' },
  { attr: 'yq-go', program: 'yq', cat: 'term' },
  { attr: 'httpie', program: 'http', cat: 'term' },
  { attr: 'btop', program: 'btop', cat: 'term' },
  { attr: 'gh', program: 'gh', cat: 'git' },
  { attr: 'lazygit', program: 'lazygit', cat: 'git' },
  { attr: 'git-lfs', program: 'git-lfs', cat: 'git' },
  { attr: 'delta', program: 'delta', cat: 'git' },
  { attr: 'ffmpeg', program: 'ffmpeg', cat: 'media' },
  { attr: 'imagemagick', program: 'magick', cat: 'media' },
  { attr: 'pandoc', program: 'pandoc', cat: 'media' },
  { attr: 'sops', program: 'sops', cat: 'secrets' },
  { attr: 'age', program: 'age', cat: 'secrets' },
];

export const pkgDescKey = (attr) => `settings.pkg_desc_${String(attr).replace(/[^a-z0-9]+/gi, '_')}`;
export const pkgCatKey = (cat) => `settings.pkg_cat_${cat}`;
