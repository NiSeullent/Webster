package business

import (
	"bytes"
	"context"
	"embed"
	"encoding/json"
	"fmt"
	"io/fs"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"

	"github.com/go-chi/chi/v5"

	"webster/server/internal/auth"
	"webster/server/internal/kernel"
	"webster/server/internal/platform/httpx"
	"webster/server/internal/policy"
)

// The sample sites of /samples (Master Order Art. 12), embedded for `webster seed` (a Go test keeps the copy in sync).
//
//go:embed seeddata
var seedFS embed.FS

// SampleFiles returns the files of an embedded sample (personal, company, creator, story, shop, restaurant).
func SampleFiles(name string) (map[string]string, error) {
	out := map[string]string{}
	root := "seeddata/" + name
	err := fs.WalkDir(seedFS, root, func(p string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return err
		}
		b, err := seedFS.ReadFile(p)
		if err != nil {
			return err
		}
		out[strings.TrimPrefix(p, root+"/")] = string(b)
		return nil
	})
	if err == nil && len(out) == 0 {
		err = fmt.Errorf("unknown sample %q", name)
	}
	return out, err
}

type seedProduct struct {
	Title, Description, Badge string
	Price                     int64
	CompareAt                 int64
	Stock                     int
}

type seedService struct {
	Title, Description string
	Minutes            int
	Price              int64
	Capacity           int
}

type seedBusiness struct {
	Name, Category, Description, Phone string
	Orders, Bookings                   bool
	Products                           []seedProduct
	Services                           []seedService
}

type seedSite struct {
	Handle, Sample, Kind, Slug string
	Business                   *seedBusiness
}

// SeedSites lists the sample sites, their owners (docs/ops/seed.md) and the business rows linked to them.
var SeedSites = []seedSite{
	{Handle: "jiwoo.kim", Sample: "personal", Kind: "profile", Slug: "jiwoo"},
	{Handle: "juno.choi", Sample: "company", Kind: "business", Slug: "hanbit-robotics", Business: &seedBusiness{
		Name: "Hanbit Robotics", Category: "robotics", Description: "Autonomous carts for small warehouses.", Phone: "031-000-0000"}},
	{Handle: "yuna.han", Sample: "creator", Kind: "portfolio", Slug: "yuna", Business: &seedBusiness{
		Name: "YUNA Merch", Category: "music", Description: "Vinyl, tees and stickers from YUNA.", Orders: true,
		Products: []seedProduct{
			{Title: "Neon Rain LP (Vinyl)", Price: 38000, Stock: 300, Badge: "LIMITED", Description: "투명 블루 바이닐 300장 한정, 사인 포함."},
			{Title: "Tour T-shirt 2027", Price: 32000, Stock: 120, Description: "오버핏 블랙 코튼 티셔츠 (M/L/XL)."},
			{Title: "Sticker pack", Price: 6000, Description: "Neon Rain 스티커 6종."},
		}}},
	{Handle: "taeyang.kang", Sample: "story", Kind: "story", Slug: "first-10k"},
	{Handle: "dohyun.yoon", Sample: "shop", Kind: "business", Slug: "yoon-ceramics", Business: &seedBusiness{
		Name: "Yoon Ceramics", Category: "ceramics", Description: "광주의 작은 작업실에서 빚는 생활 도자기.", Phone: "062-000-0000",
		Orders: true, Products: []seedProduct{
			{Title: "달항아리 Moon jar (S)", Price: 48000, Stock: 6, Badge: "BEST", Description: "백자 높이 18cm. 꽃 한 송이 꽂기 좋은 크기."},
			{Title: "분청 찻잔 Tea cup", Price: 18000, CompareAt: 22000, Stock: 30, Description: "손에 쏙 들어오는 150ml."},
			{Title: "재유 접시 Ash-glaze plate", Price: 26000, Stock: 12, Description: "지름 21cm, 파스타 한 접시."},
			{Title: "머그 Morning mug", Price: 24000, Stock: 20, Badge: "NEW", Description: "350ml, 두툼한 손잡이."},
		}}},
	{Handle: "hana.lee", Sample: "restaurant", Kind: "business", Slug: "hanas-kitchen", Business: &seedBusiness{
		Name: "Hana's Kitchen", Category: "cafe", Description: "제주 함덕 바닷가의 브런치 카페.", Phone: "064-000-0000", Bookings: true,
		Services: []seedService{
			{Title: "브런치 테이블 예약 (2–4인)", Minutes: 90, Capacity: 6, Description: "창가 자리는 예약 손님 먼저 안내해요."},
			{Title: "라떼아트 원데이 클래스", Minutes: 120, Price: 45000, Capacity: 4, Description: "하트, 튤립, 로제타까지. 음료와 디저트 포함."},
		}}},
}

// SeedListings are marketplace listings created from the sample sites' published versions.
var SeedListings = []struct {
	Handle, Slug, Kind, Entry, Title, Summary, Category string
	Price                                               int64
	Tags                                                []string
}{
	{Handle: "jiwoo.kim", Slug: "jiwoo", Kind: "design", Entry: "Jiwoo", Title: "Sage & Clay design", Category: "personal",
		Summary: "차분한 세이지와 클레이 컬러, 세리프 헤드라인. Calm sage-and-clay palette with serif headings.", Tags: []string{"design", "calm", "serif"}},
	{Handle: "dohyun.yoon", Slug: "yoon-ceramics", Kind: "component", Entry: "MakerNote", Title: "Maker's note block", Category: "business",
		Summary: "작업 과정을 번호 목록으로 보여주는 메이커 카드. A maker card with numbered steps.", Price: 3000, Tags: []string{"shop", "handmade"}},
}

// seedClient calls the real HTTP API in-process as one seeded user (contract routing, validation, policy, the sandboxed
// compiler on publish): the samples are published exactly like a user would publish them.
type seedClient struct {
	h     http.Handler
	token string
}

func (c seedClient) do(method, path string, body any, out any) (int, error) {
	var rd *bytes.Reader
	if body != nil {
		b, err := json.Marshal(body)
		if err != nil {
			return 0, err
		}
		rd = bytes.NewReader(b)
	} else {
		rd = bytes.NewReader(nil)
	}
	req := httptest.NewRequest(method, path, rd)
	req.Header.Set("Authorization", "Bearer "+c.token)
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	rec := httptest.NewRecorder()
	c.h.ServeHTTP(rec, req)
	if rec.Code >= 300 {
		return rec.Code, fmt.Errorf("%s %s: %d %s", method, path, rec.Code, strings.TrimSpace(rec.Body.String()))
	}
	if out != nil && rec.Body.Len() > 0 {
		if err := json.Unmarshal(rec.Body.Bytes(), out); err != nil {
			return rec.Code, err
		}
	}
	return rec.Code, nil
}

func (m *Module) seedHandler() (http.Handler, error) {
	if m.router == nil {
		return nil, fmt.Errorf("business: routes not registered")
	}
	authn, err := kernel.MustLookup[auth.Authenticator](m.d.Registry)
	if err != nil {
		return nil, err
	}
	mux := chi.NewRouter()
	mux.Use(httpx.RequestMeta(nil, m.log))
	mux.Use(func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			next.ServeHTTP(w, r.WithContext(policy.WithRequestCache(r.Context())))
		})
	})
	mux.Use(httpx.Authenticate(authn, m.d.Config.AllowedOrigins, nil))
	m.router.Mount(mux)
	return mux, nil
}

type pageOf[T any] struct {
	Items      []T     `json:"items"`
	NextCursor *string `json:"next_cursor"`
}

type idOnly struct {
	ID string `json:"id"`
}

// Seed implements kernel.Seeder: publishes the sample sites through the real API for the seeded demo users, with
// their business, products and services (ids synced into the sites' catalog blocks), lists two of them on the
// marketplace, and places one demo order and one booking. Idempotent: existing sites (by slug), businesses, products
// and listings are reused.
func (m *Module) Seed(ctx context.Context, sc *kernel.SeedContext) error {
	h, err := m.seedHandler()
	if err != nil {
		return err
	}
	accounts, err := kernel.MustLookup[auth.Accounts](m.d.Registry)
	if err != nil {
		return err
	}
	clients := map[string]seedClient{}
	client := func(handle string) (seedClient, error) {
		if c, ok := clients[handle]; ok {
			return c, nil
		}
		u, ok := sc.User(handle)
		if !ok {
			return seedClient{}, fmt.Errorf("seed user %s missing", handle)
		}
		tok, _, err := accounts.IssueSession(ctx, u.ID, "cli")
		if err != nil {
			return seedClient{}, err
		}
		c := seedClient{h: h, token: tok}
		clients[handle] = c
		return c, nil
	}
	sitesBySlug := map[string]string{}
	for _, s := range SeedSites {
		c, err := client(s.Handle)
		if err != nil {
			return err
		}
		u, _ := sc.User(s.Handle)
		id, err := m.seedSite(ctx, c, u.ID, s)
		if err != nil {
			return fmt.Errorf("seed site %s: %w", s.Sample, err)
		}
		sitesBySlug[s.Slug] = id
		sc.Log.Info("seed: sample site", "sample", s.Sample, "owner", s.Handle, "site_id", id)
	}
	for _, l := range SeedListings {
		c, err := client(l.Handle)
		if err != nil {
			return err
		}
		if err := seedListing(c, sitesBySlug[l.Slug], l.Kind, l.Entry, l.Title, l.Summary, l.Category, l.Price, l.Tags); err != nil {
			return fmt.Errorf("seed listing %s: %w", l.Title, err)
		}
	}
	m.seedActivity(ctx, sc, client)
	return nil
}

// isSourcePath reports whether a sample file is a Webster View source (everything else is a project asset).
func isSourcePath(p string) bool {
	for _, ext := range []string{".wview", ".wcomp", ".wdesign", ".wtemplate"} {
		if strings.HasSuffix(p, ext) {
			return true
		}
	}
	return false
}

func (m *Module) seedSite(ctx context.Context, c seedClient, ownerID string, s seedSite) (string, error) {
	all, err := SampleFiles(s.Sample)
	if err != nil {
		return "", err
	}
	files, assets := map[string]string{}, map[string]string{}
	for p, content := range all {
		if isSourcePath(p) {
			files[p] = content
		} else {
			assets[p] = content
		}
	}
	var bizID string
	if s.Business != nil {
		if bizID, err = seedBusinessRows(c, s.Business, nil); err != nil {
			return "", err
		}
		if err := syncSampleCatalog(c, bizID, files); err != nil {
			return "", err
		}
	}
	var list pageOf[struct {
		ID    string `json:"id"`
		Slug  string `json:"slug"`
		State string `json:"state"`
	}]
	if _, err := c.do(http.MethodGet, "/v1/studio/sites?limit=100", nil, &list); err != nil {
		return "", err
	}
	siteID := ""
	for _, x := range list.Items {
		if x.Slug == s.Slug {
			siteID = x.ID
			if x.State == "published" {
				if bizID != "" {
					_, err := seedBusinessRows(c, s.Business, &siteID)
					return siteID, err
				}
				return siteID, nil
			}
		}
	}
	if siteID == "" {
		title := siteTitle(files["main.wview"])
		var created idOnly
		if _, err := c.do(http.MethodPost, "/v1/studio/sites", map[string]any{"kind": s.Kind, "title": title, "slug": s.Slug,
			"visibility": "public"}, &created); err != nil {
			return "", err
		}
		siteID = created.ID
	}
	for p, content := range files {
		if _, err := c.do(http.MethodPut, "/v1/studio/sites/"+siteID+"/files/"+url.PathEscape(p), map[string]any{"content": content}, nil); err != nil {
			return "", err
		}
	}
	// Images of the sample go through the media pipeline as project assets (ADR-0846); a re-run finds them bound.
	for p, content := range assets {
		if _, err := m.mediaW.Import(ctx, ownerID, siteID, p, []byte(content)); err != nil && !httpx.IsCode(err, "conflict") {
			return "", fmt.Errorf("asset %s: %w", p, err)
		}
	}
	var ver idOnly
	if _, err := c.do(http.MethodPost, "/v1/studio/sites/"+siteID+"/versions", map[string]any{"message": "Sample site (webster seed)"}, &ver); err != nil {
		return "", err
	}
	if _, err := c.do(http.MethodPost, "/v1/studio/sites/"+siteID+"/publish", map[string]any{"version_id": ver.ID, "confirm": true}, nil); err != nil {
		return "", err
	}
	if bizID != "" {
		if _, err := seedBusinessRows(c, s.Business, &siteID); err != nil {
			return "", err
		}
	}
	return siteID, nil
}

func siteTitle(src string) string {
	m := titleRe.FindStringSubmatch(src)
	if m == nil {
		return "Sample"
	}
	return strings.NewReplacer(`\"`, `"`, `\\`, `\`, `\{`, `{`, `\}`, `}`).Replace(m[1])
}

// seedBusinessRows upserts the business (linked to siteID when given) and creates its catalog once.
func seedBusinessRows(c seedClient, b *seedBusiness, siteID *string) (string, error) {
	body := map[string]any{"name": b.Name, "category": b.Category, "description": b.Description, "accepts_orders": b.Orders,
		"accepts_bookings": b.Bookings, "status": "active"}
	if b.Phone != "" {
		body["phone"] = b.Phone
	}
	if siteID != nil {
		body["site_id"] = *siteID
	}
	var biz idOnly
	if _, err := c.do(http.MethodPut, "/v1/me/business", body, &biz); err != nil {
		return "", err
	}
	if siteID != nil {
		return biz.ID, nil
	}
	var prods pageOf[idOnly]
	if _, err := c.do(http.MethodGet, "/v1/businesses/"+biz.ID+"/products?limit=100", nil, &prods); err != nil {
		return "", err
	}
	if len(prods.Items) == 0 {
		for _, p := range b.Products {
			in := map[string]any{"title": p.Title, "price_amount": p.Price, "description": p.Description}
			if p.Stock > 0 {
				in["stock"] = p.Stock
			}
			if _, err := c.do(http.MethodPost, "/v1/me/business/products", in, nil); err != nil {
				return "", err
			}
		}
	}
	var svcs pageOf[idOnly]
	if _, err := c.do(http.MethodGet, "/v1/businesses/"+biz.ID+"/services?limit=100", nil, &svcs); err != nil {
		return "", err
	}
	if len(svcs.Items) == 0 {
		week := map[string]any{}
		for _, d := range []string{"mon", "thu", "fri", "sat", "sun"} {
			week[d] = []any{map[string]any{"start": "09:00", "end": "17:00"}}
		}
		for _, s := range b.Services {
			in := map[string]any{"title": s.Title, "duration_minutes": s.Minutes, "description": s.Description, "capacity": s.Capacity,
				"availability": week}
			if s.Price > 0 {
				in["price_amount"] = s.Price
			}
			if _, err := c.do(http.MethodPost, "/v1/me/business/services", in, nil); err != nil {
				return "", err
			}
		}
	}
	return biz.ID, nil
}

type catalogProductDTO struct {
	ID          string `json:"id"`
	Title       string `json:"title"`
	Description string `json:"description"`
	Price       Money  `json:"price"`
	InStock     bool   `json:"in_stock"`
}

type catalogServiceDTO struct {
	ID              string `json:"id"`
	Title           string `json:"title"`
	Description     string `json:"description"`
	DurationMinutes int    `json:"duration_minutes"`
	Price           *Money `json:"price"`
}

// syncSampleCatalog writes the business's real product and service ids into the sample's catalog blocks.
func syncSampleCatalog(c seedClient, bizID string, files map[string]string) error {
	src := files["main.wview"]
	if HasCatalogBlock(src, "products") {
		var prods pageOf[catalogProductDTO]
		if _, err := c.do(http.MethodGet, "/v1/businesses/"+bizID+"/products?limit=100", nil, &prods); err != nil {
			return err
		}
		var list []CatalogProduct
		for _, p := range prods.Items {
			cp := CatalogProduct{ID: p.ID, Title: p.Title, Price: p.Price.Amount, Currency: p.Price.Currency, Description: p.Description,
				SoldOut: !p.InStock}
			for _, sp := range SeedSites {
				if sp.Business == nil {
					continue
				}
				for _, x := range sp.Business.Products {
					if x.Title == p.Title {
						cp.Badge = x.Badge
						if x.CompareAt > 0 {
							v := x.CompareAt
							cp.CompareAt = &v
						}
					}
				}
			}
			list = append(list, cp)
		}
		src = SyncCatalogBlock(src, "products", ProductsBlock(list))
	}
	if HasCatalogBlock(src, "services") {
		var svcs pageOf[catalogServiceDTO]
		if _, err := c.do(http.MethodGet, "/v1/businesses/"+bizID+"/services?limit=100", nil, &svcs); err != nil {
			return err
		}
		var list []CatalogService
		for _, s := range svcs.Items {
			cs := CatalogService{ID: s.ID, Title: s.Title, Minutes: s.DurationMinutes, Description: s.Description}
			if s.Price != nil {
				v := s.Price.Amount
				cs.Price, cs.Currency = &v, s.Price.Currency
			}
			list = append(list, cs)
		}
		src = SyncCatalogBlock(src, "services", ServicesBlock(list))
	}
	files["main.wview"] = src
	return nil
}

func seedListing(c seedClient, siteID, kind, entry, title, summary, category string, price int64, tags []string) error {
	var mine pageOf[struct {
		ID    string `json:"id"`
		Title string `json:"title"`
	}]
	if _, err := c.do(http.MethodGet, "/v1/me/listings?limit=100", nil, &mine); err != nil {
		return err
	}
	for _, l := range mine.Items {
		if l.Title == title {
			return nil
		}
	}
	var vers pageOf[idOnly]
	if _, err := c.do(http.MethodGet, "/v1/studio/sites/"+siteID+"/versions?limit=1", nil, &vers); err != nil {
		return err
	}
	if len(vers.Items) == 0 {
		return fmt.Errorf("site %s has no version", siteID)
	}
	var l idOnly
	if _, err := c.do(http.MethodPost, "/v1/marketplace/listings", map[string]any{"kind": kind, "title": title, "summary": summary,
		"description": summary, "category": category, "tags": tags, "price_amount": price, "license": "commercial",
		"source_site_id": siteID, "demo_site_id": siteID,
		"first_version": map[string]any{"source_version_id": vers.Items[0].ID, "version": "1.0.0", "entry": entry,
			"changelog": "First release"}}, &l); err != nil {
		return err
	}
	_, err := c.do(http.MethodPatch, "/v1/marketplace/listings/"+l.ID, map[string]any{"status": "published"}, nil)
	return err
}

// seedActivity places one demo order (jiwoo.kim buys from Yoon Ceramics) and one booking request (jiwoo.kim at
// Hana's Kitchen) so the dashboards are not empty. Best effort: skipped when payments are not configured.
func (m *Module) seedActivity(ctx context.Context, sc *kernel.SeedContext, client func(string) (seedClient, error)) {
	buyer, err := client("jiwoo.kim")
	if err != nil {
		return
	}
	var orders pageOf[idOnly]
	if _, err := buyer.do(http.MethodGet, "/v1/orders?limit=1", nil, &orders); err != nil || len(orders.Items) > 0 {
		return
	}
	shop, ok, err := m.ByOwner(ctx, sc.Users["dohyun.yoon"].ID)
	if err == nil && ok {
		var prods pageOf[idOnly]
		if _, err := buyer.do(http.MethodGet, "/v1/businesses/"+shop.ID+"/products?limit=2", nil, &prods); err == nil && len(prods.Items) > 0 {
			body := map[string]any{"product_id": prods.Items[0].ID, "quantity": 1}
			if shop.SiteID != nil {
				body["via_site_id"] = *shop.SiteID
			}
			if _, err := buyer.do(http.MethodPost, "/v1/cart/items", body, nil); err == nil {
				req := httptest.NewRequest(http.MethodPost, "/v1/checkout", strings.NewReader(`{"business_id":"`+shop.ID+`","buyer_note":"선물 포장 부탁드려요"}`))
				req.Header.Set("Authorization", "Bearer "+buyer.token)
				req.Header.Set("Content-Type", "application/json")
				req.Header.Set("Idempotency-Key", "seed-order-"+shop.ID)
				rec := httptest.NewRecorder()
				buyer.h.ServeHTTP(rec, req)
				if rec.Code != http.StatusCreated {
					sc.Log.Info("seed: demo order skipped", "status", rec.Code, "body", rec.Body.String())
				}
			}
		}
	}
	cafe, ok, err := m.ByOwner(ctx, sc.Users["hana.lee"].ID)
	if err == nil && ok {
		var svcs pageOf[idOnly]
		if _, err := buyer.do(http.MethodGet, "/v1/businesses/"+cafe.ID+"/services?limit=1", nil, &svcs); err == nil && len(svcs.Items) > 0 {
			body := map[string]any{"note": "창가 자리 부탁드려요"}
			if cafe.SiteID != nil {
				body["via_site_id"] = *cafe.SiteID
			}
			_, _ = buyer.do(http.MethodPost, "/v1/services/"+svcs.Items[0].ID+"/bookings", body, nil)
		}
	}
}
