import Foundation
import Capacitor
import StoreKit

// Compras de la App Store con StoreKit 2, sin librerías de terceros. Aquí no se decide nada: se entrega a app/native.js cada compra firmada
// por Apple (jwsRepresentation) y es el Worker quien comprueba la firma y activa Premium.
@objc(FlorviaComprasPlugin)
public class FlorviaComprasPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "FlorviaComprasPlugin"
    public let jsName = "FlorviaCompras"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "products", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "buy", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "restore", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "active", returnType: CAPPluginReturnPromise)
    ]
    private var updates: Task<Void, Never>?

    // Renovaciones y compras aprobadas más tarde. Se cierran aquí; la app las manda al Worker al abrirse, con «active».
    override public func load() {
        updates = Task.detached {
            for await result in Transaction.updates {
                if case .verified(let transaction) = result { await transaction.finish() }
            }
        }
    }

    deinit { updates?.cancel() }

    // { ids } → { products: [{ id, price }] }, con el precio ya escrito como en la tienda de cada país.
    @objc func products(_ call: CAPPluginCall) {
        let ids = call.getArray("ids", String.self) ?? []
        Task {
            do {
                let found = try await Product.products(for: ids)
                call.resolve(["products": found.map { ["id": $0.id, "price": $0.displayPrice] }])
            } catch {
                call.reject("products", nil, error)
            }
        }
    }

    // { id, token } → { status: "ok" | "cancelled" | "pending", signed }. El token (un UUID) dice de qué jardín es la compra.
    @objc func buy(_ call: CAPPluginCall) {
        guard let id = call.getString("id"), let token = UUID(uuidString: call.getString("token") ?? "") else {
            call.reject("input")
            return
        }
        Task {
            do {
                guard let product = try await Product.products(for: [id]).first else {
                    call.reject("products")
                    return
                }
                let outcome = try await product.purchase(options: [.appAccountToken(token)])
                switch outcome {
                case .success(let result):
                    if case .verified(let transaction) = result { await transaction.finish() }
                    call.resolve(["status": "ok", "signed": [result.jwsRepresentation]])
                case .userCancelled:
                    call.resolve(["status": "cancelled"])
                case .pending:
                    call.resolve(["status": "pending"])
                @unknown default:
                    call.reject("unknown")
                }
            } catch {
                call.reject("buy", nil, error)
            }
        }
    }

    // Pregunta a Apple (puede pedir la contraseña) y devuelve lo que sigue en vigor.
    @objc func restore(_ call: CAPPluginCall) {
        Task {
            do {
                try await AppStore.sync()
                call.resolve(["signed": await self.signedEntitlements()])
            } catch {
                call.reject("restore", nil, error)
            }
        }
    }

    // Lo que sigue en vigor según el iPhone, sin molestar a la persona.
    @objc func active(_ call: CAPPluginCall) {
        Task { call.resolve(["signed": await self.signedEntitlements()]) }
    }

    private func signedEntitlements() async -> [String] {
        var out: [String] = []
        for await result in Transaction.currentEntitlements { out.append(result.jwsRepresentation) }
        return out
    }
}
