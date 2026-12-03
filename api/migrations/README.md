# Nâng cấp iMap theo plan 03/12/2026

Áp dụng `2026-12-03-ux.sql` cho cơ sở dữ liệu iMap v2 đã có schema `imap`. Migration bổ sung cột và bảng, giữ ID, ngày, thứ tự, ghi chú của các lượt ghé cũ và tạo tuyến đầu tiên cho từng ngày. Khóa duy nhất Trip–địa điểm được bỏ để hỗ trợ nhiều lượt ghé. Vai trò owner/editor/viewer cũ được giữ. Chỉ chủ Trip được đánh dấu tham gia lúc chuyển dữ liệu. Mốc thành viên cũ giữ phạm vi chủ Trip và chính thành viên.

## Kiểm tra trên staging

1. Trích schema thực tế bằng `pg_dump --schema-only --schema=imap` và sao lưu dữ liệu. Xác nhận kiểu ID, cặp khóa Trip–thành viên, các khóa của `trip_stops` và các cột ngày trước khi áp dụng. DDL iMap v2 gốc được quản lý tại VPS.
2. Ghi số Trip và lượt ghé theo ngày, cùng ID, thứ tự, ghi chú của các lượt ghé. Tạm dừng tác vụ ghi từ bản API cũ trước khi áp dụng migration. API cũ dùng `ON CONFLICT (trip_id, place_id)` nên cần cập nhật API và frontend cùng đợt.
3. Chạy migration trên bản sao staging bằng `psql` rồi đối chiếu dữ liệu và chạy kiểm thử API. Giao dịch SQL hủy cả đợt nếu dữ liệu cũ không ánh xạ được.

```sh
psql -v ON_ERROR_STOP=1 -f api/migrations/2026-12-03-ux.sql
pytest -q api/tests
node --test tests/timeline.test.mjs
```

4. Chạy kịch bản Đà Lạt trong plan với tài khoản chủ Trip, người chỉ xem và người ngoài. Kiểm tra cả phản hồi Trip và định tuyến khi gỡ quyền. Sau khi staging đạt, sao lưu và áp dụng cùng trình tự trên VPS. Nếu cần trở về API cũ, dùng bản sao lưu trước nâng cấp vì dữ liệu mới có thể chứa nhiều lượt ghé tại cùng địa điểm.

## Định tuyến

Đặt `OSRM_BASE_URL` thành URL gốc của dịch vụ OSRM có hồ sơ ô tô do người vận hành duyệt. Đã thử trên dịch vụ demo OSRM với một cặp điểm TP.HCM (2,68 km, 229 giây) và một cặp điểm Đà Lạt (5,85 km, 481,9 giây). Xác nhận hạn mức, độ phủ và thời gian hành trình thực tế trước khi chọn cấu hình cho VPS.

Chỉ bật `OSRM_ALLOW_PRIVATE_ORIGINS=true` trên endpoint tin cậy được phép nhận các tọa độ mốc riêng. Khi vắng nhà cung cấp hoặc nhà cung cấp lỗi, iMap hiển thị đường chim bay nếu có đủ tọa độ. Thời lượng nhập tay vẫn dùng được cho lịch. Backend kiểm tra quyền khi lấy các chặng và kiểm tra lại trước khi trả về. Kết quả chặng riêng chỉ tồn tại trong lần tính.
