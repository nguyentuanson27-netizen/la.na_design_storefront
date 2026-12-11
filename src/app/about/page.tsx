import Link from "@/components/brand/localized-link";

import { BRAND } from "@/brand";
import { PageBreadcrumbs, PageHeader, PageShell } from "@/components/brand/page-chrome";
import { createStorefrontRoute, type RequestI18n } from "@/routes/factory";
import { loadAboutRoute, type AboutRouteProps } from "@/routes/about";
import type { AboutViewModel } from "@/routes/evergreen-model";
import { ABOUT_FAQ } from "@/routes/about-copy";
import { buildAboutMetadata } from "@/routes/metadata/about";

function render(data: AboutViewModel, { t, rich }: RequestI18n) {
  const name = BRAND.identity.name;
  const alias = BRAND.identity.searchAlias;
  const { opens, closes } = BRAND.contact.supportHours;

  return (
    <PageShell>
      <PageBreadcrumbs
        items={[{ label: "Trang chủ", href: "/" }, { label: t("Về {name}", { name }) }]}
      />
      <PageHeader
        eyebrow={t("Thương hiệu thời trang nữ thiết kế")}
        title={t("Về {name}", { name })}
        lead={t(data.positioning)}
      />

      {/* Quote Banner */}
      <div className="mt-8 rounded-lg border border-[#8B5E3C]/20 bg-[#FDFBF9] p-6 text-center md:p-8">
        <blockquote className="font-display text-xl italic tracking-[-0.01em] text-[#8B5E3C] md:text-2xl">
          “Charismatic in every yard of cloth”
        </blockquote>
        <p className="mt-3 text-sm text-black/70 md:text-base">
          {t("Đánh thức vẻ đẹp tự tin, thanh tao và kiêu hãnh của người phụ nữ hiện đại qua ngôn ngữ thời trang tinh tế.")}
        </p>
      </div>

      <div className="mt-12 grid max-w-3xl gap-14">
        {/* Section 1 */}
        <section aria-labelledby="brand-origin-heading">
          <h2
            id="brand-origin-heading"
            className="font-display text-2xl tracking-[-0.03em] md:text-3xl"
          >
            {t("1. Về Thương Hiệu {name} — Hành Trình Tôn Vinh Nét Duyên Việt", { name })}
          </h2>
          <div className="mt-4 space-y-4 text-base leading-7 text-black/75">
            <p>
              {rich("Thành lập từ <strong>năm 2022</strong>, <strong>{name}</strong> (hay còn được biết đến với tên gọi thân thuộc <strong>{alias}</strong>) là thương hiệu thời trang nữ thiết kế cao cấp, được tạo dựng từ niềm đam mê gìn giữ và làm mới nét đẹp trang phục truyền thống của người phụ nữ Việt Nam trong nhịp sống đương đại.", { name, alias })}
            </p>
            <p>
              {rich("Ngay từ những ngày đầu khởi dựng, {name} đã định hình cho mình một lối đi riêng: <strong>Nữ tính, sang trọng, thanh lịch và mang đậm bản sắc Á Đông</strong>. Thương hiệu nhanh chóng khẳng định vị thế trong lòng phái đẹp qua những sáng tạo đặc sắc: từ những tà <strong>áo dài cách tân 4 tà</strong> thướt tha, bay bổng; những mẫu <strong>đầm tiệc</strong> quý phái, kiêu kỳ; cho đến các <strong>set đồ</strong> dạo phố, công sở chỉn chu mang tính ứng dụng cao.", { name })}
            </p>
            <p>
              {t("Với La.na, mỗi người phụ nữ là một đóa hoa mang vẻ đẹp và khí chất riêng biệt. Chúng tôi không chạy theo những xu hướng nhất thời, mà tập trung kiến tạo nên những thiết kế có giá trị bền vững cùng thời gian — nơi sự e ấp, dịu dàng hòa quyện cùng phong thái độc lập, rạng rỡ của người phụ nữ thế hệ mới.")}
            </p>
          </div>
        </section>

        {/* Section 2 */}
        <section aria-labelledby="craftsmanship-heading">
          <h2
            id="craftsmanship-heading"
            className="font-display text-2xl tracking-[-0.03em] md:text-3xl"
          >
            {t("2. Dấu Ấn Thiết Kế & Triết Lý Chế Tác")}
          </h2>
          <p className="mt-3 text-base leading-7 text-black/75">
            {t("Để đáp ứng sự đa dạng trong phong cách và nhu cầu của quý cô ở từng sự kiện hay thời điểm trong năm, {name} xây dựng tiêu chuẩn khắt khe xuyên suốt trong mọi dòng sản phẩm:", { name })}
          </p>
          <div className="mt-6 grid gap-6 sm:grid-cols-3">
            <div className="rounded-md border border-black/10 bg-[#FAFAFA] p-5">
              <h3 className="font-display text-lg font-medium tracking-[-0.01em]">
                {t("Chất liệu cao cấp & êm dịu")}
              </h3>
              <p className="mt-2 text-sm leading-6 text-black/70">
                {t("Mỗi bộ sưu tập kết hợp linh hoạt nhiều dòng vải dệt tự nhiên, tơ lụa, voan tơ và gấm mềm mại, mang lại cảm giác thoáng nhẹ, êm dịu và giữ chuẩn phom dáng.")}
              </p>
            </div>
            <div className="rounded-md border border-black/10 bg-[#FAFAFA] p-5">
              <h3 className="font-display text-lg font-medium tracking-[-0.01em]">
                {t("Phom dáng chuẩn vóc Việt")}
              </h3>
              <p className="mt-2 text-sm leading-6 text-black/70">
                {t("Nghiên cứu tỷ lệ cơ thể phụ nữ Á Đông, từng đường cắt rập khéo léo tôn vinh đường cong tự nhiên và che khuyết điểm tinh tế mà vẫn thoải mái khi vận động.")}
              </p>
            </div>
            <div className="rounded-md border border-black/10 bg-[#FAFAFA] p-5">
              <h3 className="font-display text-lg font-medium tracking-[-0.01em]">
                {t("Hoàn thiện tỉ mỉ từng chi tiết")}
              </h3>
              <p className="mt-2 text-sm leading-6 text-black/70">
                {t("Đường kim mũi chỉ may giấu chỉ tinh xảo, phụ liệu cùng các chi tiết đính kết thủ công được chăm chút hài hòa, tạo nên dấu ấn sang trọng và độc bản.")}
              </p>
            </div>
          </div>
        </section>

        {/* Section 3 */}
        <section aria-labelledby="products-heading">
          <h2
            id="products-heading"
            className="font-display text-2xl tracking-[-0.03em] md:text-3xl"
          >
            {t("3. Những Dòng Sản Phẩm Cốt Lõi")}
          </h2>
          <div className="mt-6 grid gap-6 sm:grid-cols-2">
            <div className="border-l-2 border-[#8B5E3C] pl-4">
              <h3 className="font-display text-lg font-medium">{t("Áo Dài Cách Tân (Dấu Ấn 4 Tà & Lễ Hội)")}</h3>
              <p className="mt-2 text-sm leading-6 text-black/70">
                {t("Dòng sản phẩm biểu tượng với phom 4 tà thướt tha, kết hợp giữa nét cổ truyền và phong cách hiện đại. Sự lựa chọn hoàn hảo cho ngày Tết, lễ dạm ngõ, ăn hỏi và cưới hỏi.")}
              </p>
            </div>
            <div className="border-l-2 border-[#8B5E3C] pl-4">
              <h3 className="font-display text-lg font-medium">{t("Đầm Tiệc Quý Phái")}</h3>
              <p className="mt-2 text-sm leading-6 text-black/70">
                {t("Các mẫu đầm dáng xòe, suông hoặc chiết eo nhẹ tôn vinh thần thái đài các, kiêu sa của quý cô trong những buổi tiệc mừng, dạ yến và sự kiện quan trọng.")}
              </p>
            </div>
            <div className="border-l-2 border-[#8B5E3C] pl-4">
              <h3 className="font-display text-lg font-medium">{t("Set Đồ Thanh Lịch")}</h3>
              <p className="mt-2 text-sm leading-6 text-black/70">
                {t("Phối hợp ăn ý giữa áo kiểu cùng chân váy hoặc quần suông thời thượng. Thiết kế mang tính ứng dụng cao, giúp nàng luôn tự tin và chỉn chu suốt ngày dài.")}
              </p>
            </div>
            <div className="border-l-2 border-[#8B5E3C] pl-4">
              <h3 className="font-display text-lg font-medium">{t("Các Bộ Sưu Tập Nghệ Thuật")}</h3>
              <p className="mt-2 text-sm leading-6 text-black/70">
                {rich("Ra mắt theo mùa với các câu chuyện thi vị như <em>Diệp Họa Thư</em>, <em>Xuân Hoài Kí</em>, <em>Tịnh Sắc</em>, <em>Lạc Nguyệt</em>, <em>Liên Sắc</em>, <em>Lập Thu</em>...")}
              </p>
            </div>
          </div>
        </section>

        {/* Section 4 */}
        <section aria-labelledby="experience-heading">
          <h2
            id="experience-heading"
            className="font-display text-2xl tracking-[-0.03em] md:text-3xl"
          >
            {t("4. Nâng Tầm Trải Nghiệm Khách Hàng")}
          </h2>
          <ul className="mt-4 space-y-4 text-base leading-7 text-black/75">
            <li className="flex items-start gap-3">
              <span className="font-semibold text-[#8B5E3C]">•</span>
              <div>
                {rich("<strong>Tiên phong công nghệ Thử Đồ Ảo AI (Virtual Try-On):</strong> Trực quan hóa hình ảnh ướm thử trang phục ngay trên trang sản phẩm của website, giúp quý cô tự tin lựa chọn kiểu dáng phù hợp trước khi đặt hàng.")}
              </div>
            </li>
            <li className="flex items-start gap-3">
              <span className="font-semibold text-[#8B5E3C]">•</span>
              <div>
                {rich("<strong>Tư vấn tận tâm 1:1:</strong> Đội ngũ tư vấn viên am hiểu sâu sắc về phom dáng và 3 bảng size chuyên biệt (Form rộng, Form vừa, Form nhỏ) luôn sẵn sàng hỗ trợ từ {opens} đến {closes} mỗi ngày.", { opens, closes })}
              </div>
            </li>
            <li className="flex items-start gap-3">
              <span className="font-semibold text-[#8B5E3C]">•</span>
              <div>
                {rich("<strong>Chính sách đổi hàng trong 15 ngày:</strong> Cam kết hỗ trợ đổi size, đổi mẫu linh hoạt và giao hàng tận nơi trên toàn quốc, đảm bảo sự an tâm tuyệt đối khi mua sắm online.")}
              </div>
            </li>
          </ul>
        </section>

        {/* Section 5 - Legal & Entity Facts */}
        <section aria-labelledby="legal-heading" className="border-t border-black/10 pt-10">
          <h2 id="legal-heading" className="font-display text-2xl tracking-[-0.02em] md:text-3xl">
            {t("Thông tin pháp lý")}
          </h2>
          <p className="mt-2 text-sm text-black/60">
            {t("Thông tin định danh doanh nghiệp minh bạch và địa chỉ tiếp nhận hỗ trợ chính thức.")}
          </p>
          <dl className="mt-6 grid max-w-2xl gap-6 text-base leading-7 sm:grid-cols-2">
            <div>
              <dt className="text-xs font-semibold uppercase tracking-[0.13em] text-black/60">{t("Thương hiệu")}</dt>
              <dd className="mt-2 text-black/80 font-medium">
                {name} ({alias})
              </dd>
            </div>
            <div>
              <dt className="text-xs font-semibold uppercase tracking-[0.13em] text-black/60">{t("Đơn vị chủ quản")}</dt>
              <dd className="mt-2 text-black/80 font-medium">{data.legalEntityName}</dd>
            </div>
            <div>
              <dt className="text-xs font-semibold uppercase tracking-[0.13em] text-black/60">{t("Mã số thuế")}</dt>
              <dd className="mt-2 text-black/80 font-medium">
                {data.taxCode} — {t("ngày cấp:")} {data.taxIdIssueDate}
              </dd>
            </div>
            <div>
              <dt className="text-xs font-semibold uppercase tracking-[0.13em] text-black/60">{t("Năm thành lập")}</dt>
              <dd className="mt-2 text-black/80 font-medium">2022</dd>
            </div>
            <div className="sm:col-span-2">
              <dt className="text-xs font-semibold uppercase tracking-[0.13em] text-black/60">
                {t("Địa chỉ đăng ký kinh doanh")}
              </dt>
              <dd className="mt-2 text-black/80 font-medium">{data.registeredAddress}</dd>
            </div>
            <div className="sm:col-span-2">
              <dt className="text-xs font-semibold uppercase tracking-[0.13em] text-black/60">
                {t("Địa chỉ kinh doanh & nhận hàng đổi trả")}
              </dt>
              <dd className="mt-2 text-black/80 font-medium">{data.businessAddress}</dd>
            </div>
            <div>
              <dt className="text-xs font-semibold uppercase tracking-[0.13em] text-black/60">Hotline / Zalo</dt>
              <dd className="mt-2 text-black/80 font-medium">
                <a href={`tel:${BRAND.contact.telephoneInternational}`} className="hover:underline">
                  {BRAND.contact.telephone.replace(/^(\d{4})(\d{3})(\d{3})$/, "$1 $2 $3")}
                </a>
              </dd>
            </div>
            <div>
              <dt className="text-xs font-semibold uppercase tracking-[0.13em] text-black/60">{t("Email hỗ trợ & CSKH")}</dt>
              <dd className="mt-2 text-black/80 font-medium">
                <a href={`mailto:${BRAND.contact.email}`} className="hover:underline">
                  {BRAND.contact.email}
                </a>
              </dd>
            </div>
            <div className="sm:col-span-2">
              <dt className="text-xs font-semibold uppercase tracking-[0.13em] text-black/60">{t("Email công ty")}</dt>
              <dd className="mt-2 text-black/80 font-medium">{data.legalEmail}</dd>
            </div>
          </dl>
        </section>

        {/* Section 6 - FAQ */}
        <section aria-labelledby="faq-heading" className="border-t border-black/10 pt-10">
          <h2 id="faq-heading" className="font-display text-2xl tracking-[-0.02em] md:text-3xl">
            {t("6. Câu Hỏi Thường Gặp (FAQ)")}
          </h2>
          <div className="mt-6 space-y-6">
            {ABOUT_FAQ.map(({ question, answer }) => (
              <div key={question} className="rounded-lg border border-black/10 p-5">
                <h3 className="font-display text-lg font-medium">{t(question)}</h3>
                <p className="mt-2 text-sm leading-6 text-black/70">{t(answer)}</p>
              </div>
            ))}
          </div>
        </section>
      </div>

      <p className="mt-14 max-w-2xl border-t border-black/10 pt-8 text-sm leading-6 text-black/65">
        {t("Cần hỗ trợ?")}{" "}
        <Link
          className="underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-4"
          href="/contact"
        >
          {t("Liên hệ {name}", { name: BRAND.identity.name })}
        </Link>
        .
      </p>

      {/* The statement IP2Location's LITE licence (section 3) prescribes, verbatim in English and
          translated for the Vietnamese page: a plain, crawlable link to www.ip2location.com. */}
      <p className="mt-4 max-w-2xl text-xs leading-5 text-black/65">
        {BRAND.identity.name} {t("sử dụng cơ sở dữ liệu IP2Location LITE cho")}{" "}
        <a
          className="underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-4"
          href="https://www.ip2location.com"
        >
          {t("định vị địa lý theo IP")}
        </a>
        .
      </p>
    </PageShell>
  );
}

const route = createStorefrontRoute<AboutRouteProps, AboutViewModel>({
  load: loadAboutRoute,
  render,
  // A direct call to the canonical builder: the route contract accepts no other shape here.
  metadata: (props) => buildAboutMetadata(props),
});

export const generateMetadata = route.generateMetadata;
export default route.Page;
