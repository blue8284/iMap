# Kế hoạch tái thiết kế UX iMap

**Đề xuất ngày 03/12/2026.** Collections và Trips là hai mục ngang hàng trong hồ sơ iMap. Collections trả lời “Mình đã lưu những chỗ nào?”. Trips trả lời “Mình sẽ đi chỗ nào, theo thứ tự nào, mất bao lâu?”. Cả hai dùng chung địa điểm. Một người có thể có nhiều bộ sưu tập và nhiều chuyến đi.

## 1. Điểm xuất phát của kế hoạch

- Trên [iMap đang chạy](https://imap.xuandai.space/), màn hình khách đặt bản đồ, bộ lọc, điểm xuất phát và menu ngữ cảnh cạnh nhau. Nút **Hội bạn & Trip** mở đăng nhập. Phần sau đăng nhập được rà qua mã nguồn trên `main`, commit `ae921684`. Chưa đối chiếu giao diện sau đăng nhập trên bản đang chạy.
- **Bộ sưu tập đã lưu** hiện gồm preset lọc địa điểm và bộ mốc xuất phát. Tag nhiều giá trị, AND/OR và chế độ bản đồ/danh sách đã có. **Thêm vào Trip** xuất hiện khi Trip đã được kích hoạt. [Bộ lọc và chi tiết ghim](https://github.com/blue8284/iMap/blob/ae921684a7885d02c77adcbaef2847237553cc5a/public/js/layers.js) · [Luồng Trip](https://github.com/blue8284/iMap/blob/ae921684a7885d02c77adcbaef2847237553cc5a/public/js/trips.js)
- Backend đã có bạn bè, thành viên và vai trò Trip, điểm xuất phát của từng thành viên, mốc chung và điểm dừng theo ngày. Mô hình điểm dừng hiện dùng một cặp Trip–địa điểm, nên thêm lại cùng địa điểm sẽ cập nhật lượt cũ. Mã bản đồ có đường chim bay và gọi OSRM dạng bảng khoảng cách, cần bổ sung tuyến có hình đường, thời lượng và thứ tự chặng. [API Trip](https://github.com/blue8284/iMap/blob/ae921684a7885d02c77adcbaef2847237553cc5a/api/app/routers/trips.py) · [Mã bản đồ](https://github.com/blue8284/iMap/blob/ae921684a7885d02c77adcbaef2847237553cc5a/public/js/map.js)

## 2. Điều hướng và bố cục

| Khu vực | Nội dung mặc định | Thao tác chính |
|---|---|---|
| **Collections** | Tất cả địa điểm đã lưu, tag, bộ sưu tập và mục **Được chia sẻ** | Lưu địa điểm, lọc, thêm vào Trip |
| **Trips** | Chuyến của tôi và **Được chia sẻ**. Mở Trip thấy tổng quan và thanh chọn ngày | Tạo Trip, mở lịch theo ngày |
| **Hội bạn** trong hồ sơ | Lời mời, danh sách bạn, điểm hẹn bạn đã chia sẻ với mình | Kết bạn, chia sẻ hoặc quản lý mốc |
| **Điểm xuất phát của tôi** trong hồ sơ | Mốc riêng đã lưu và danh sách người được dùng | Lưu, đổi mốc mặc định, thu hồi quyền |

Desktop dùng danh sách hoặc timeline bên trái và bản đồ bên phải. Chọn một ghim/chặng sẽ cuộn tới dòng tương ứng. Mobile mặc định vào **Lịch trình** khi mở Trip, chuyển sang **Bản đồ** bằng một nút cùng màn hình. Phần tổng quan và ngày đang xem giữ nguyên khi chuyển. Người xem mở link Trip vào đúng ngày được gửi. Kéo để sắp xếp trên thiết bị hỗ trợ, kèm nút **Lên / Xuống** cho bàn phím và thao tác chạm.

## 3. Collections

- Một địa điểm có nhiều tag như **Cà phê ngon**, **Cà phê đẹp**, **Đà Lạt**. Giữ cách lọc AND/OR, trạng thái Muốn đi/Đã đi/Yêu thích và tìm theo tên. Tag là nhãn của địa điểm. Collection là danh sách có tên, có thể chứa cùng một địa điểm với collection khác. Các bộ lọc lưu cũ xuất hiện dưới **Bộ lọc đã lưu**. Từ kết quả lọc có thể **Tạo bộ sưu tập từ kết quả này**, với danh sách thành viên cố định tại lúc lưu và có thể sửa sau. Chia sẻ danh sách cố định giúp chủ bộ sưu tập xem trước chính xác các ghim người nhận sẽ thấy.
- Chi tiết ghim có **Chi phí tham khảo** tùy chọn. Nhập một số hoặc khoảng, đơn vị **mỗi người** hoặc **cả nhóm**, tiền tệ mặc định VND và ghi chú ngắn như “vé vào cổng”. Ô trống là chưa có giá. Giá 0 hiển thị **Miễn phí**. Dự toán tại Trip lấy giá của địa điểm làm sẵn khi thêm, và có thể sửa riêng cho lượt ghé. Trip không cần cập nhật dự toán cũ khi giá tham khảo đổi.
- Chọn **Thêm vào Trip** từ chi tiết ghim hoặc thanh thao tác khi chọn nhiều ghim. Hộp chọn có **Trip → Ngày → Tuyến**, nhớ lựa chọn gần nhất trong phiên và có **Tạo chuyến mới**. Sau khi lưu, hiển thị **Xem lịch trình**. Trong Trip có chiều ngược lại **Thêm điểm từ Collections**.
- Xuất CSV/JSON giữ định dạng hiện có trong giai đoạn đầu. Nếu bổ sung trường chi phí vào xuất/nhập, thêm trường tùy chọn và kiểm thử tệp cũ. Dữ liệu thiếu giá vẫn lưu bình thường.

## 4. Trips, ngày và tuyến

Trip có nhiều ngày, mỗi ngày có một hoặc nhiều tuyến nối tiếp, ví dụ sáng và chiều. Tuyến gồm các điểm dừng có thứ tự. Mỗi lượt ghé có ID riêng, số phút dừng, ghi chú và giá dự kiến riêng. Có thể ghé lại cùng một quán hoặc quay về khách sạn trong cùng Trip. Ngày có thể đặt tên **Ngày 1** trước rồi gắn lịch và múi giờ địa phương sau. Giờ chưa nhập thì hiển thị thời lượng tương đối.

**Màn hình ngày** có phần tổng quan và hai phần trên timeline:

| Phần | Chủ Trip thao tác | Màn hình hiển thị |
|---|---|---|
| **Đến điểm tập hợp** | Chọn một mốc chung trên bản đồ hoặc trong Collections. Chọn người thực sự đi và mốc xuất phát họ đã cho phép dùng. Nếu cả nhóm bắt đầu ở cùng mốc, chọn **Xuất phát cùng nhau** | Hàng riêng cho mỗi người hoặc điểm xuất phát, phương tiện, km, phút, giờ nên đi nếu có giờ hẹn. Hiển thị **Chưa có điểm xuất phát** cho người chưa gửi |
| **Đi cùng nhau** | Chọn giờ khởi hành, phương tiện, thứ tự ghé, số phút nghỉ tại mỗi điểm. Thêm thời gian chờ hoặc chặng nối nếu có | Số thứ tự trên bản đồ, giờ tới/rời, khoảng cách và thời gian từng chặng, thời gian dừng, thời điểm kết thúc và dự toán |
| **Tổng quan ngày và Trip** | Đổi giữa các ngày, mở chi tiết từ số tổng | Tổng km/phút đi cùng nhau, thời gian dừng/chờ, giờ kết thúc, dự toán đã có và số điểm thiếu giá. Trip tổng hợp các ngày theo cùng quy tắc |

### Quy tắc tính

- **Đến điểm hẹn:** tính từng mốc → điểm hẹn độc lập. Ví dụ An 4 km/15 phút, Bình 9 km/30 phút. Hẹn 08:00 thì gợi ý rời lúc 07:45 và 07:30 với thời gian đệm 0. Nếu cần biết cả nhóm phải dành bao lâu để tập hợp, dùng chặng lâu nhất khi mọi người xuất phát cùng giờ. Quãng đường riêng của một người bằng chặng đến hẹn cộng các chặng chung họ đi.
- **Đi cùng nhau:** cộng các chặng theo thứ tự đã lưu, kể cả chặng từ điểm tập hợp tới điểm đầu. Tổng ngày tính cả chặng nối giữa các tuyến nếu điểm cuối và điểm đầu khác nhau. Chủ Trip có thể xác nhận chặng nối hoặc đánh dấu **Chưa lên lịch đoạn nối** để tổng thể hiện còn thiếu. Chặng về chỉ được tính khi thêm vào lịch.
- **Timeline:** giờ tới = giờ rời điểm trước + thời gian chạy. Giờ rời = giờ tới + thời gian dừng/chờ đã nhập. Ví dụ khởi hành 08:00, 22 km tương ứng 65 phút chạy và 95 phút dừng thì kết thúc 10:40. Nếu tuyến chiều có giờ cố định và giờ tới vượt mốc đó, báo lịch bị trễ với số phút ước tính.
- **Chi phí:** nhân giá mỗi người với số người thực sự tham gia lượt ghé, cộng giá cả nhóm một lần. Ví dụ 4 người ăn sáng 60–80 nghìn/người, cộng 120 nghìn tiền đỗ cho cả nhóm, dự toán đã có **360–440 nghìn đồng**. Nếu một ghim còn thiếu giá, ghi **còn 1 điểm chưa có giá**. Hiển thị theo từng tiền tệ nếu Trip dùng nhiều loại tiền. Chi phí di chuyển hoặc vé chung chỉ xuất hiện khi được nhập.
- **Đường và ETA:** thử nghiệm nhà cung cấp với các chuyến nội đô TP.HCM và chuyến Đà Lạt. Chỉ hiện phương tiện đã xác minh có hồ sơ tuyến phù hợp. Nếu dùng cấu hình driving hiện có thì gắn nhãn **Ô tô**. Các thuật ngữ **Ước tính**, **Đang tính** và **Chưa tính được đường** đi tới từng chặng. Có thể hiển thị đường chim bay bằng nét đứt và nhãn riêng khi tính tuyến thất bại, ETA theo đường để trống và tổng đánh dấu thiếu. Thời lượng đã nhập tay có thể dùng cho timeline, kèm nhãn. Khi đổi phương tiện, thứ tự hoặc tọa độ, tính lại chặng ảnh hưởng và bỏ kết quả trả về của lần tính cũ.

## 5. Chia sẻ và điểm xuất phát

Dùng ba thao tác độc lập. **Kết bạn** tạo kết nối. **Chia sẻ Collection/Trip** cấp quyền xem nội dung. **Chia sẻ điểm xuất phát** cấp quyền dùng một mốc cho một người bạn cụ thể hoặc một Trip cụ thể. Một người có thể mở Trip để tham khảo mà không nằm trong danh sách đi. Người xem được cập nhật mốc và trạng thái tham gia của chính họ.

| Tình huống | Luồng đề xuất |
|---|---|
| Vừa kết bạn | Sau khi chấp nhận, hiện tùy chọn **Chia sẻ điểm xuất phát với [Tên]**. Chọn mốc có sẵn, ghim mới hoặc **Để sau**. Khuyến khích chọn ga, quán hoặc điểm đón gần nhà. Người kia có thể chia sẻ theo chiều ngược lại khi muốn |
| Được chia sẻ Collection | Mở xem các địa điểm ngay. Nếu hai người muốn dùng một mốc lâu dài, thao tác tại **Hội bạn**. Quyền xem Collection không chuyển các mốc riêng |
| Mở Trip lần đầu | Chủ Trip mời bằng tên tài khoản. Người nhận vào Trip với quyền xem. Nếu được mời đi cùng hoặc chọn **Tôi sẽ đi**, hiện một thẻ **Bạn xuất phát từ đâu?** với ba lựa chọn **Dùng mốc đã lưu**, **Ghim mốc cho chuyến này**, **Để sau**. Trước khi lưu hiện tên mốc và ai có quyền xem |
| Lập chuyến lần sau | Nếu bạn đã chia sẻ mốc riêng với chủ Trip, chủ Trip thấy trạng thái **Có mốc đã chia sẻ**. Thành viên chỉ cần xác nhận **Dùng mốc đã lưu cho chuyến này** một lần. Các ngày sau dùng lại mặc định và cho phép đổi riêng một ngày, ví dụ ngày 2 đi từ homestay |
| Có người chưa dùng iMap hoặc chưa muốn chia sẻ | Chủ Trip thêm mốc công cộng như **Đón ở ga**. Chủ Trip thấy người nào đã gửi hoặc còn thiếu, vẫn lập được tuyến chung |
| Đổi hoặc thu hồi mốc | Sửa hồ sơ sẽ áp dụng cho lần chọn mới. Mốc đã xác nhận trong Trip giữ theo lịch đã chốt và có nút **Cập nhật cho chuyến này**. Thu hồi mốc trong Trip hoặc rút quyền xem ưu tiên áp dụng ngay với dữ liệu đang chia sẻ và các chặng dẫn xuất |

**Phạm vi hiển thị đề xuất.** Mốc hồ sơ mặc định riêng tư. Mốc được xác nhận cho Trip mặc định chỉ người đó và chủ Trip thấy tọa độ, nhãn chi tiết và chặng riêng. Tất cả người xem thấy điểm tập hợp, giờ hẹn và tuyến chung. Chủ mốc có thể chọn **Cho người tham gia Trip xem mốc này** tại màn hình xác nhận, với danh sách người tham gia. Chia sẻ lại Trip cho một người mới vẫn tuân theo phạm vi đã chọn. Khi rời Trip, thu hồi quyền xem hoặc gỡ mốc, xóa khỏi phản hồi API, dữ liệu bản đồ và cache các chặng tương ứng. Mốc GPS là một tọa độ chọn lúc cần, có thể dùng ghim tay thay thế. Với preset nguồn cũ, yêu cầu người dùng kiểm tra và xác nhận trước khi đưa lên hồ sơ hoặc Trip. Co-edit và clone để sau MVP.

## 6. Backlog triển khai trên repo hiện tại

| Đợt | Công việc | Điều kiện nghiệm thu |
|---|---|---|
| **1. Điều hướng và Collections** | Tách hai mục trong `public/index.html`, `main.js` và CSS. Tái dùng `layers.js`, `places_modal.js`, Leaflet và API tags/places. Thêm dữ liệu collection, thành viên collection, quyền viewer và giá tham khảo nullable. Giữ preset cũ trong mục lưu riêng | Lọc cùng lúc nhiều tag, một ghim nằm ở hai bộ sưu tập chỉ có một hồ sơ địa điểm. Khách vẫn mở được bản đồ công khai. Viewer mở collection đã chia sẻ và không sửa được |
| **2. Trình lập tuyến** | Tách UI quản lý Trip khỏi hộp Hội bạn. Thêm ngày, tuyến và lượt ghé. Chuyển từng nhóm `day_number` cũ thành một tuyến, giữ thứ tự và ghi chú. Thêm thao tác lưu thứ tự một lần, nháp và timeline, chọn mốc chung, dự toán. Tái dùng Trip hiện có và đường dẫn cũ nếu đang dùng | Trip cũ giữ điểm dừng và thứ tự. Một nơi xuất hiện hai lần có hai lượt ghé riêng. Trip một người, một ngày hoặc nhiều ngày đều tạo được. Đổi giờ, thời gian nghỉ và thứ tự cập nhật tổng tương ứng |
| **3. Mời xem và mốc xuất phát** | Dùng nền `friends.py`, `trip_members`, `trip_origins`. Bổ sung mốc hồ sơ, phạm vi cấp quyền và trạng thái tham gia độc lập. Đặt viewer làm mặc định cho lời mời mới. Xem xét các quyền editor hiện hữu trước khi đổi hành vi. Điều chỉnh phản hồi và kiểm tra quyền ở API trước khi mở luồng mới | Bạn bè mới chỉ thấy trạng thái có mốc sau khi được cấp quyền. Viewer có thể xác nhận/hủy mốc của mình, không chỉnh lịch. Một người xem tham khảo không bị đưa vào dự toán hay danh sách cần điền mốc |
| **4. Tính quãng đường và hoàn thiện** | Đưa tính tuyến qua backend, giữ kết quả theo đầu vào và phạm vi truy cập. Xác minh hồ sơ phương tiện, dữ liệu đường, hạn mức và thời lượng thực tế trước khi chọn dịch vụ. Vẽ tuyến chung và chặng riêng theo quyền. Chạy kiểm thử hồi quy API và walkthrough desktop/mobile | Đối chiếu km từng người, km tuyến chung, ETA, chặng nối và chi phí. Lỗi định tuyến vẫn cho sửa Trip, không hiện 0 km giả. Thu hồi điểm xuất phát làm biến mất cả ghim lẫn chặng ở phiên xem kế tiếp |

**Phụ thuộc và chuyển dữ liệu.** Repo dùng FastAPI, PostgreSQL, Nginx và Vanilla JS/Leaflet. DDL gốc được ghi trong tài liệu iMap v2 là nằm ở repo/hạ tầng PostgreSQL trên VPS, nên đối chiếu schema thực trước khi viết migration. Thêm bảng/cột trước, chuyển dữ liệu có thể chạy lại, đối chiếu số Trip/điểm dừng/thứ tự, kiểm thử staging rồi mới chuyển giao diện. Giữ ID địa điểm và quyền đã lưu. Đặt mốc nhạy cảm cũ ở phạm vi hẹp đến khi chủ mốc xác nhận. [Kế hoạch triển khai v2](https://github.com/blue8284/iMap/blob/ae921684a7885d02c77adcbaef2847237553cc5a/docs/plans/2026-12-02-imap-v2-implementation.md)

**Kiểm tra quyền trước khi bật chia sẻ.** Trong API Trip hiện tại, truy vấn chi tiết lấy nhãn/tọa độ mốc thành viên cùng `share_origin`, còn thao tác thêm điểm dừng chỉ kiểm tra ID địa điểm có tồn tại. Khi triển khai, lọc trường theo người gọi ở backend và kiểm tra quyền đọc địa điểm khi thêm. Đề xuất xem trước dữ liệu xuất hiện trong Trip/Collection khi bấm chia sẻ. Dùng dữ liệu tối thiểu để hiện địa điểm trong lịch, gồm tên, tọa độ và địa chỉ nếu có. Ghi chú cá nhân, tag riêng và lịch sử ghé không đi theo mặc định. Với địa điểm mượn từ người khác, giữ quyền truy cập gốc và thay bằng trạng thái **Địa điểm không còn được chia sẻ** khi nguồn bị thu hồi. Kiểm tra cả link sâu, phản hồi JSON, bản đồ và cache bằng ba tài khoản, gồm owner, viewer và người ngoài. [API Trip](https://github.com/blue8284/iMap/blob/ae921684a7885d02c77adcbaef2847237553cc5a/api/app/routers/trips.py)

## 7. Kịch bản duyệt MVP

Dùng Trip mẫu **Đà Lạt cuối tuần** với hai ngày, ba người, hai mốc xuất phát và một điểm tập hợp. Lưu quán có ba tag và chi phí mỗi người. Thêm quán vào hai ngày, đặt thời gian nghỉ khác nhau, đổi thứ tự một lượt ghé và kiểm tra giờ kết thúc. Một bạn đã chia sẻ mốc với chủ Trip xác nhận một lần. Một bạn dùng ga làm điểm đón. Mời thêm người chỉ xem. Dùng tài khoản người xem để kiểm tra giờ hẹn và tuyến chung. Thu hồi một mốc và xác nhận tuyến riêng biến mất, lịch chung vẫn mở được.

Khi thử với người dùng, quan sát họ có tự tìm được **Thêm vào Trip**, tự trả lời được **mấy giờ tôi phải đi** và **cả nhóm đi bao xa sau khi gặp nhau**, và hiểu ai thấy mốc trước khi bấm lưu. Đây là các tiêu chí để duyệt luồng trước khi đầu tư vào tối ưu thứ tự tự động, cùng chỉnh sửa hoặc sao chép Trip.
